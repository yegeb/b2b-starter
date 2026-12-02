#!/usr/bin/env bash
# G6 persistence probe. It needs a running session.
#
#   verify-session-persistence.sh write   before the teardown
#   verify-session-persistence.sh check   after the recreate
#
# `write` stores one synthetic token in a PostgreSQL row (schema ops, outside
# the application schema), a Redis key and a
# private bucket object, and keeps the token in the session log directory.
# `check` reads all three and compares them with the kept token.
# K4 extends the check with a synthetic quote, order and uploaded image.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE="${1:?usage: $0 write|check}"
NS=g6-persistence
PG_IMAGE="${B2B_PG_IMAGE:-postgres:15-bookworm}"
PG_HOST="$(tf "$PERSISTENT_ROOT" output -raw postgres_host)"
REDIS_HOST="$(tf "$PERSISTENT_ROOT" output -raw redis_host)"
TOKEN_FILE="$LOG_DIR/g6-probe-token"
OBJECT="gs://$PROJECT-files/g6-probe/token.txt"

latest() { gcloud secrets versions access latest --secret="$1" --project="$PROJECT" --quiet; }

gcloud container clusters get-credentials "$CLUSTER" --zone="$ZONE" --project="$PROJECT" >/dev/null 2>&1
kubectl delete namespace "$NS" --ignore-not-found --wait=true >/dev/null
kubectl create namespace "$NS" >/dev/null
trap 'kubectl delete namespace "$NS" --wait=false >/dev/null 2>&1 || true' EXIT
kubectl -n "$NS" create secret generic data \
  --from-file=owner=<(latest b2b-postgres-owner-password) \
  --from-file=redis=<(latest b2b-redis-password) \
  --from-file=ca.crt=<(latest b2b-postgres-ca-cert) >/dev/null
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: probe
spec:
  restartPolicy: Never
  containers:
    - name: c
      image: $PG_IMAGE
      command: ["bash", "-c", "apt-get update -qq >/dev/null && apt-get install -y -qq redis-tools >/dev/null && touch /tmp/ready && sleep 1800"]
      readinessProbe:
        exec: { command: ["test", "-f", "/tmp/ready"] }
        periodSeconds: 5
      volumeMounts:
        - { name: data, mountPath: /s, readOnly: true }
  volumes:
    - name: data
      secret: { secretName: data }
EOF
kubectl -n "$NS" wait --for=condition=Ready pod/probe --timeout=10m >/dev/null

PSQL="PGPASSWORD=\$(cat /s/owner) psql 'host=$PG_HOST dbname=medusa user=b2b_owner sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -tA"
REDIS="REDISCLI_AUTH=\$(cat /s/redis) redis-cli -h $REDIS_HOST"
pod() { kubectl -n "$NS" exec probe -- bash -c "$1"; }

case "$MODE" in
  write)
    token="g6-$(date -u +%Y%m%dT%H%M%SZ)-$RANDOM"
    pod "$PSQL -c 'drop table if exists public.g6_probe' -c 'create schema if not exists ops' -c 'create table if not exists ops.g6_probe (token text primary key, written_at timestamptz not null default now())' -c \"insert into ops.g6_probe (token) values ('$token')\"" >/dev/null
    pod "$REDIS set g6:probe '$token'" >/dev/null
    printf '%s' "$token" | gcloud storage cp - "$OBJECT" --quiet >/dev/null 2>&1
    printf '%s' "$token" > "$TOKEN_FILE"
    say "wrote $token to PostgreSQL, Redis and $OBJECT"
    ;;
  check)
    token="$(cat "$TOKEN_FILE")"
    failures=0
    got=$(pod "$PSQL -c \"select token from ops.g6_probe where token = '$token'\"")
    if [ "$got" = "$token" ]; then say "PASS PostgreSQL row $token"; else say "FAIL PostgreSQL row: got '$got'"; failures=$((failures + 1)); fi
    got=$(pod "$REDIS get g6:probe")
    if [ "$got" = "$token" ]; then say "PASS Redis key g6:probe"; else say "FAIL Redis key: got '$got'"; failures=$((failures + 1)); fi
    got=$(gcloud storage cat "$OBJECT" 2>/dev/null || true)
    if [ "$got" = "$token" ]; then say "PASS bucket object $OBJECT"; else say "FAIL bucket object: got '$got'"; failures=$((failures + 1)); fi
    exit "$failures"
    ;;
  *)
    echo "usage: $0 write|check" >&2
    exit 2
    ;;
esac
