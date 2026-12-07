#!/usr/bin/env bash
# Add the first version of each runtime secret (G2, G4). Terraform owns the
# secret containers. The values never enter Terraform state, the repository or
# the terminal.
#
# The script is idempotent. It adds a version to a password, key or
# certificate secret only when the secret has none. It adds a version to a
# connection string secret only when the expected value differs from the
# latest one, for example after the scheme changed. It compares the values
# without printing them. It generates passwords and the TLS material of
# PostgreSQL and Redis at run time.
#
# The team CA private key stays on this machine, outside the repository, in
# B2B_CA_DIR (default ~/.config/b2b-starter-48a/team-ca). Keep a copy offline
# with the account owner. Clients receive only the CA certificate. The CA is
# valid for 365 days and each server certificate for 180 days: see
# infra/README.md for the expiry dates and the re-issue step.
set -euo pipefail

PROJECT="${B2B_PROJECT_ID:-b2b-starter-48a}"
CA_DIR="${B2B_CA_DIR:-$HOME/.config/b2b-starter-48a/team-ca}"
PERSISTENT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/persistent" && pwd)"

# Succeed when the secret has an enabled version. Stop the whole script when
# the lookup itself fails, so a failed lookup never leads to a new password or
# signing secret that replaces one in use (review of #181).
has_version() {
  local out
  if ! out="$(gcloud secrets versions list "$1" --project="$PROJECT" \
    --filter='state=ENABLED' --limit=1 --format='value(name)' 2>/dev/null)"; then
    echo "ERROR: cannot list the versions of $1; stopping before any change" >&2
    exit 1
  fi
  [ -n "$out" ]
}

# Read the value from standard input and store it as a new version.
add_version() {
  gcloud secrets versions add "$1" --project="$PROJECT" --data-file=- --quiet >/dev/null
  echo "added a version to $1"
}

latest() {
  gcloud secrets versions access latest --secret="$1" --project="$PROJECT" --quiet
}

seed_random() {
  if has_version "$1"; then
    echo "kept $1"
    return
  fi
  openssl rand -hex 32 | tr -d '\n' | add_version "$1"
}

PG_HOST="$(terraform -chdir="$PERSISTENT" output -raw postgres_host)"
REDIS_HOST="$(terraform -chdir="$PERSISTENT" output -raw redis_host)"

for name in b2b-postgres-owner-password b2b-postgres-app-password \
  b2b-redis-password b2b-jwt-secret b2b-cookie-secret b2b-revalidate-secret; do
  seed_random "$name"
done


WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# The team CA signs the PostgreSQL and Redis server certificates.
if [ ! -f "$CA_DIR/ca.key" ]; then
  if has_version b2b-ca-cert; then
    echo "b2b-ca-cert exists, but the CA key is not in $CA_DIR. Restore the key from the offline copy." >&2
    exit 1
  fi
  (umask 077 && mkdir -p "$CA_DIR")
  (umask 077 && openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$CA_DIR/ca.key" -out "$CA_DIR/ca.crt" -days 365 \
    -subj "/O=b2b-starter/CN=b2b-starter team CA" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null)
  echo "created the team CA in $CA_DIR"
fi
if has_version b2b-ca-cert; then
  echo "kept b2b-ca-cert"
else
  add_version b2b-ca-cert < "$CA_DIR/ca.crt"
fi

# issue_server_cert <secret prefix> <subject alternative names>
# Issue a P-256 server certificate from the team CA when the key or the
# certificate secret has no version.
issue_server_cert() {
  local prefix="$1" san="$2"
  if has_version "$prefix-server-key" && has_version "$prefix-server-cert"; then
    echo "kept $prefix-server-key and $prefix-server-cert"
    return
  fi
  (umask 077 && openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$WORK/$prefix.key" -out "$WORK/$prefix.csr" \
    -subj "/O=b2b-starter/CN=$prefix" 2>/dev/null)
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=%s\n' \
    "$san" > "$WORK/$prefix.ext"
  openssl x509 -req -in "$WORK/$prefix.csr" -CA "$CA_DIR/ca.crt" -CAkey "$CA_DIR/ca.key" \
    -CAcreateserial -days 180 -sha256 -extfile "$WORK/$prefix.ext" -out "$WORK/$prefix.crt" 2>/dev/null
  add_version "$prefix-server-key" < "$WORK/$prefix.key"
  add_version "$prefix-server-cert" < "$WORK/$prefix.crt"
}

issue_server_cert b2b-postgres "IP:$PG_HOST,DNS:b2b-postgres"
# 127.0.0.1 lets the Redis startup script check the server over TLS locally.
issue_server_cert b2b-redis "IP:$REDIS_HOST,IP:127.0.0.1,DNS:b2b-redis"

# set_value <secret>: store standard input as a new version when it differs
# from the latest version. Neither value is printed.
set_value() {
  cat > "$WORK/value"
  if has_version "$1" && cmp -s "$WORK/value" <(latest "$1"); then
    echo "kept $1"
  else
    add_version "$1" < "$WORK/value"
  fi
  rm -f "$WORK/value"
}

# Connection strings. No sslmode parameter: the application sets verified TLS
# from DATABASE_CA_CERT_FILE (apps/backend/src/utils/database-tls.ts). Redis
# accepts only TLS, so its URL uses rediss://, and the application verifies
# the server with REDIS_CA_CERT_FILE (apps/backend/src/utils/redis-config.ts).
#
# Read each password into a variable first (review finding R2). A failed read
# stops the script under set -e, and an empty value stops it too, so a URL
# with an empty password never becomes the latest version.
# infra/scripts/test-seed-secrets-fail-closed.sh checks this.
password() {
  local value
  # Bash clears set -e inside a command substitution, so check the status here.
  if ! value="$(latest "$1")"; then
    echo "ERROR: cannot read $1; stopping before any connection string changes" >&2
    return 1
  fi
  if [ -z "$value" ]; then
    echo "ERROR: $1 is empty; stopping before any connection string changes" >&2
    return 1
  fi
  printf '%s' "$value"
}
APP_PW="$(password b2b-postgres-app-password)"
OWNER_PW="$(password b2b-postgres-owner-password)"
REDIS_PW="$(password b2b-redis-password)"
(umask 077 && printf 'postgres://b2b_app:%s@%s:5432/medusa' "$APP_PW" "$PG_HOST" | set_value b2b-database-url)
(umask 077 && printf 'postgres://b2b_owner:%s@%s:5432/medusa' "$OWNER_PW" "$PG_HOST" | set_value b2b-database-migration-url)
(umask 077 && printf 'rediss://default:%s@%s:6379' "$REDIS_PW" "$REDIS_HOST" | set_value b2b-redis-url)
unset APP_PW OWNER_PW REDIS_PW
