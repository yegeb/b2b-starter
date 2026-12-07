#!/usr/bin/env bash
# Verify the private PostgreSQL and Redis VMs (G4). It needs a running session
# with both data VMs ready.
#
# From a pod in the cluster:
# - PostgreSQL accepts the runtime role over TLS that verifies the server
#   certificate against the team CA.
# - PostgreSQL refuses a client without TLS.
# - A client that trusts another CA refuses the server certificate, with libpq
#   and with the Node.js pg driver and the TLS options of
#   apps/backend/src/utils/database-tls.ts.
# - The schema owner creates a table and the runtime role writes rows to it.
#   The runtime role cannot create a table.
# - Redis accepts only TLS. It answers a client that verifies the server
#   certificate and sends the password, also the Node.js ioredis client with
#   the TLS options of apps/backend/src/utils/redis-config.ts. It refuses a
#   plaintext client, and a client that trusts another CA refuses it.
# - The Node.js clients refuse a certificate that does not name the host.
# From a pod on the node network (an address outside the pods range):
# - Both data ports are unreachable.
#
# Secret values go into a temporary Kubernetes Secret and are never printed.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=b2b-verify
PG_IMAGE="${B2B_PG_IMAGE:-postgres:15-bookworm}"
REDIS_IMAGE="${B2B_REDIS_IMAGE:-redis:7-bookworm}"
NODE_IMAGE="${B2B_NODE_IMAGE:-node:22-bookworm-slim}"
PG_HOST="$(tf "$PERSISTENT_ROOT" output -raw postgres_host)"
REDIS_HOST="$(tf "$PERSISTENT_ROOT" output -raw redis_host)"
failures=0

latest() { gcloud secrets versions access latest --secret="$1" --project="$PROJECT" --quiet; }

check() {
  local label="$1" expect="$2" code="$3" got
  got=$([ "$code" -eq 0 ] && echo allow || echo deny)
  if [ "$got" = "$expect" ]; then
    printf 'PASS %-6s %s\n' "$expect" "$label"
  else
    printf 'FAIL expected %s, got %s: %s\n' "$expect" "$got" "$label"
    failures=$((failures + 1))
  fi
}

# x <pod> <expect> <label> <command> [expected output pattern]
x() {
  local pod="$1" expect="$2" label="$3" cmd="$4" pattern="${5:-}" out code
  set +e
  out=$(kubectl -n "$NS" exec "$pod" -- bash -c "$cmd" 2>&1)
  code=$?
  set -e
  if [ -n "$pattern" ] && [ "$code" -eq 0 ] && ! grep -qE "$pattern" <<<"$out"; then
    code=99
  fi
  check "$label" "$expect" "$code"
  # Show the server's refusal reason for denied checks. It never holds a secret.
  if [ "$expect" = deny ]; then
    grep -m1 -oE 'FATAL:.*|ERROR:.*|unable to verify.*|certificate verify failed|self-signed certificate.*|NOAUTH.*|timed out|Connection refused|Server closed the connection|Connection reset by peer|I/O error|does not match certificate.*|unable to get local issuer certificate' <<<"$out" | sed 's/^/     reason: /' || true
  fi
}

kube_credentials
kubectl delete namespace "$NS" --ignore-not-found --wait=true >/dev/null
kubectl create namespace "$NS" >/dev/null
# Wait for the delete: verify-release.sh fails on a namespace without a
# default-deny egress policy, and a namespace that is still terminating is one.
trap 'kubectl delete namespace "$NS" --wait=true --timeout=180s >/dev/null 2>&1 || true' EXIT

kubectl -n "$NS" create secret generic data \
  --from-file=app=<(latest b2b-postgres-app-password) \
  --from-file=owner=<(latest b2b-postgres-owner-password) \
  --from-file=redis=<(latest b2b-redis-password) \
  --from-file=ca.crt=<(latest b2b-ca-cert) >/dev/null

pod() {
  # pod <name> <image> <hostNetwork>
  kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: v1
kind: Pod
metadata:
  name: $1
spec:
  hostNetwork: $3
  restartPolicy: Never
  containers:
    - name: c
      image: $2
      command: ["sleep", "1800"]
      volumeMounts:
        - name: data
          mountPath: /s
          readOnly: true
  volumes:
    - name: data
      secret:
        secretName: data
EOF
}

pod pg "$PG_IMAGE" false
pod redis "$REDIS_IMAGE" false
pod node "$NODE_IMAGE" false
pod hostnet "$PG_IMAGE" true
for p in pg redis node hostnet; do
  kubectl -n "$NS" wait --for=condition=Ready "pod/$p" --timeout=10m >/dev/null
done

APP="host=$PG_HOST dbname=medusa user=b2b_app"
OWNER="host=$PG_HOST dbname=medusa user=b2b_owner"

echo "== PostgreSQL from a pod ($(kubectl -n "$NS" get pod pg -o jsonpath='{.status.podIP}'))"
x pg allow "runtime role over verified TLS (sslmode=verify-full)" \
  "PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=verify-full sslrootcert=/s/ca.crt' -tAc 'select ssl, version from pg_stat_ssl where pid = pg_backend_pid()'" '^t\|TLSv1\.[23]'
x pg deny "client without TLS (sslmode=disable)" \
  "PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=disable' -tAc 'select 1'"
x pg deny "libpq client that trusts another CA" \
  "openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout /tmp/o.key -out /tmp/other-ca.crt -days 1 -subj '/CN=other CA' 2>/dev/null && PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=verify-full sslrootcert=/tmp/other-ca.crt' -tAc 'select 1'"
x pg deny "wrong password" \
  "PGPASSWORD=wrong psql '$APP sslmode=verify-full sslrootcert=/s/ca.crt' -tAc 'select 1'"
x pg deny "superuser login over the network" \
  "PGPASSWORD=\$(cat /s/owner) psql 'host=$PG_HOST dbname=medusa user=postgres sslmode=verify-full sslrootcert=/s/ca.crt' -tAc 'select 1'"
x pg allow "schema owner creates a table (migration role)" \
  "PGPASSWORD=\$(cat /s/owner) psql '$OWNER sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -c 'drop table if exists g4_probe; create table g4_probe (id serial primary key, note text not null)'"
x pg allow "runtime role inserts and reads a row" \
  "PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -tAc \"insert into g4_probe (note) values ('g4') returning id\"" '^[0-9]+'
x pg deny "runtime role creates a table" \
  "PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -c 'create table g4_denied (id int)'"
x pg deny "runtime role creates a database" \
  "PGPASSWORD=\$(cat /s/app) psql '$APP sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -c 'create database g4_denied'"
x pg allow "schema owner drops the probe table" \
  "PGPASSWORD=\$(cat /s/owner) psql '$OWNER sslmode=verify-full sslrootcert=/s/ca.crt' -v ON_ERROR_STOP=1 -c 'drop table g4_probe'"

echo "== Node.js pg and ioredis clients with the application TLS options"
kubectl -n "$NS" exec node -- bash -c 'cd /tmp && npm install --silent --no-audit --no-fund pg@8 ioredis@5 >/dev/null 2>&1' || true
kubectl -n "$NS" exec pg -- cat /tmp/other-ca.crt | kubectl -n "$NS" exec -i node -- bash -c 'cat > /tmp/other-ca.crt'
# Both probes use the TLS options that the application builds:
# { ca: <PEM>, rejectUnauthorized: true } (database-tls.ts, redis-config.ts).
# The optional third argument replaces the name that the client checks in the
# server certificate, to prove that a certificate for another host fails.
PG_PROBE='const { Client } = require("/tmp/node_modules/pg");
const fs = require("fs");
const ssl = { ca: fs.readFileSync(process.argv[1], "utf8"), rejectUnauthorized: true };
if (process.argv[2]) ssl.servername = process.argv[2];
const c = new Client({ host: process.env.PGHOST, database: "medusa", user: "b2b_app",
  password: fs.readFileSync("/s/app", "utf8"), ssl });
c.connect().then(() => c.query("select 1")).then(() => { console.log("connected"); return c.end(); })
  .catch((e) => { console.error(e.message); process.exit(1); });'
# The template literal is JavaScript, not a shell expansion.
# shellcheck disable=SC2016
REDIS_PROBE='const Redis = require("/tmp/node_modules/ioredis");
const fs = require("fs");
const tls = { ca: fs.readFileSync(process.argv[1], "utf8"), rejectUnauthorized: true };
if (process.argv[2]) tls.servername = process.argv[2];
const pw = encodeURIComponent(fs.readFileSync("/s/redis", "utf8"));
const r = new Redis(`rediss://default:${pw}@${process.env.REDISHOST}:6379`,
  { tls, lazyConnect: true, maxRetriesPerRequest: 0, retryStrategy: () => null });
let cause;
r.on("error", (e) => { cause = cause ?? e; });
r.connect().then(() => r.ping()).then((p) => { console.log(p); return r.quit(); })
  .catch((e) => { console.error((cause ?? e).message); process.exit(1); });'
x node allow "Node pg with the team CA" \
  "PGHOST=$PG_HOST node -e '$PG_PROBE' /s/ca.crt" '^connected'
x node deny "Node pg that trusts another CA" \
  "PGHOST=$PG_HOST node -e '$PG_PROBE' /tmp/other-ca.crt"
x node deny "Node pg when the certificate does not name the host" \
  "PGHOST=$PG_HOST node -e '$PG_PROBE' /s/ca.crt b2b-wrong-host.invalid"
x node allow "Node ioredis with the team CA" \
  "REDISHOST=$REDIS_HOST node -e '$REDIS_PROBE' /s/ca.crt" '^PONG'
x node deny "Node ioredis that trusts another CA" \
  "REDISHOST=$REDIS_HOST node -e '$REDIS_PROBE' /tmp/other-ca.crt"
x node deny "Node ioredis when the certificate does not name the host" \
  "REDISHOST=$REDIS_HOST node -e '$REDIS_PROBE' /s/ca.crt b2b-wrong-host.invalid"

echo "== Redis from a pod"
kubectl -n "$NS" exec pg -- cat /tmp/other-ca.crt | kubectl -n "$NS" exec -i redis -- bash -c 'cat > /tmp/other-ca.crt'
RCLI="redis-cli -h $REDIS_HOST -p 6379"
x redis allow "authenticated PING over verified TLS" \
  "REDISCLI_AUTH=\$(cat /s/redis) $RCLI --tls --cacert /s/ca.crt ping" '^PONG'
x redis deny "plaintext client with the password" \
  "out=\$(REDISCLI_AUTH=\$(cat /s/redis) timeout 10 $RCLI ping 2>&1); echo \"\$out\"; [ \"\$out\" = PONG ]"
x redis deny "TLS client that trusts another CA" \
  "out=\$(REDISCLI_AUTH=\$(cat /s/redis) $RCLI --tls --cacert /tmp/other-ca.crt ping 2>&1); echo \"\$out\"; [ \"\$out\" = PONG ]"
x redis deny "TLS client without a password" \
  "out=\$($RCLI --tls --cacert /s/ca.crt ping 2>&1); echo \"\$out\"; [ \"\$out\" = PONG ]"
x redis allow "TLS only, append-only persistence and noeviction" \
  "export REDISCLI_AUTH=\$(cat /s/redis); c=\"$RCLI --tls --cacert /s/ca.crt\"; \$c config get port | tr '\n' ' ' | grep -q 'port 0' && \$c config get appendonly | tr '\n' ' ' | grep -q 'appendonly yes' && \$c config get maxmemory-policy | tr '\n' ' ' | grep -q noeviction"

# The cache Redis server of the Caching Module (#305): same TLS and password,
# no persistence, its own memory limit, noeviction.
CCLI="redis-cli -h $REDIS_HOST -p 6380"
x redis allow "cache: authenticated PING over verified TLS" \
  "REDISCLI_AUTH=\$(cat /s/redis) $CCLI --tls --cacert /s/ca.crt ping" '^PONG'
x redis deny "cache: plaintext client with the password" \
  "out=\$(REDISCLI_AUTH=\$(cat /s/redis) timeout 10 $CCLI ping 2>&1); echo \"\$out\"; [ \"\$out\" = PONG ]"
x redis deny "cache: TLS client without a password" \
  "out=\$($CCLI --tls --cacert /s/ca.crt ping 2>&1); echo \"\$out\"; [ \"\$out\" = PONG ]"
x redis allow "cache: TLS only, no persistence, a memory limit and noeviction" \
  "export REDISCLI_AUTH=\$(cat /s/redis); c=\"$CCLI --tls --cacert /s/ca.crt\"; \$c config get port | tr '\n' ' ' | grep -q 'port 0' && \$c config get appendonly | tr '\n' ' ' | grep -q 'appendonly no' && \$c config get save | tr '\n' ' ' | grep -qx 'save *' && ! \$c config get maxmemory | tr '\n' ' ' | grep -qx 'maxmemory 0 *' && \$c config get maxmemory-policy | tr '\n' ' ' | grep -q noeviction"

echo "== From the node network ($(kubectl -n "$NS" get pod hostnet -o jsonpath='{.status.podIP}'), outside the pods range)"
x hostnet deny "TCP 5432 to PostgreSQL" "timeout 5 bash -c '</dev/tcp/$PG_HOST/5432'"
x hostnet deny "TCP 6379 to Redis" "timeout 5 bash -c '</dev/tcp/$REDIS_HOST/6379'"
x hostnet deny "TCP 6380 to the cache Redis" "timeout 5 bash -c '</dev/tcp/$REDIS_HOST/6380'"

echo "failures=$failures"
exit "$failures"
