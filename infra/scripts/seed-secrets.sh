#!/usr/bin/env bash
# Add the first version of each runtime secret (G2, G4). Terraform owns the
# secret containers. The values never enter Terraform state, the repository or
# the terminal.
#
# The script is idempotent: it adds a version only to a secret that has none.
# It generates passwords and the PostgreSQL TLS material at run time.
#
# The team CA private key stays on this machine, outside the repository, in
# B2B_POSTGRES_CA_DIR (default ~/.config/b2b-starter-48a/postgres-ca). Keep a
# copy offline with the account owner. Clients receive only the CA certificate.
set -euo pipefail

PROJECT="${B2B_PROJECT_ID:-b2b-starter-48a}"
CA_DIR="${B2B_POSTGRES_CA_DIR:-$HOME/.config/b2b-starter-48a/postgres-ca}"
PERSISTENT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/persistent" && pwd)"

has_version() {
  [ -n "$(gcloud secrets versions list "$1" --project="$PROJECT" \
    --filter='state=ENABLED' --limit=1 --format='value(name)' 2>/dev/null)" ]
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
  b2b-redis-password b2b-jwt-secret b2b-cookie-secret; do
  seed_random "$name"
done

# PostgreSQL TLS: a team CA and a server certificate for the VM address.
if has_version b2b-postgres-server-cert && has_version b2b-postgres-server-key \
  && has_version b2b-postgres-ca-cert; then
  echo "kept the PostgreSQL TLS secrets"
else
  umask 077
  mkdir -p "$CA_DIR"
  if [ ! -f "$CA_DIR/ca.key" ]; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
      -keyout "$CA_DIR/ca.key" -out "$CA_DIR/ca.crt" -days 365 \
      -subj "/O=b2b-starter/CN=b2b-starter PostgreSQL CA" \
      -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
      -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
    echo "created the team CA in $CA_DIR"
  fi
  WORK="$(mktemp -d)"
  trap 'rm -rf "$WORK"' EXIT
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -keyout "$WORK/server.key" -out "$WORK/server.csr" \
    -subj "/O=b2b-starter/CN=$PG_HOST" 2>/dev/null
  printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:%s,DNS:b2b-postgres\n' \
    "$PG_HOST" > "$WORK/server.ext"
  openssl x509 -req -in "$WORK/server.csr" -CA "$CA_DIR/ca.crt" -CAkey "$CA_DIR/ca.key" \
    -CAcreateserial -days 180 -sha256 -extfile "$WORK/server.ext" -out "$WORK/server.crt" 2>/dev/null
  add_version b2b-postgres-server-key < "$WORK/server.key"
  add_version b2b-postgres-server-cert < "$WORK/server.crt"
  add_version b2b-postgres-ca-cert < "$CA_DIR/ca.crt"
fi

# Connection strings. No sslmode parameter: the application sets verified TLS
# from DATABASE_CA_CERT_FILE (apps/backend/src/utils/database-tls.ts).
if has_version b2b-database-url; then
  echo "kept b2b-database-url"
else
  printf 'postgres://b2b_app:%s@%s:5432/medusa' "$(latest b2b-postgres-app-password)" "$PG_HOST" \
    | add_version b2b-database-url
fi

if has_version b2b-database-migration-url; then
  echo "kept b2b-database-migration-url"
else
  printf 'postgres://b2b_owner:%s@%s:5432/medusa' "$(latest b2b-postgres-owner-password)" "$PG_HOST" \
    | add_version b2b-database-migration-url
fi

if has_version b2b-redis-url; then
  echo "kept b2b-redis-url"
else
  printf 'redis://default:%s@%s:6379' "$(latest b2b-redis-password)" "$REDIS_HOST" \
    | add_version b2b-redis-url
fi
