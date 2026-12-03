#!/usr/bin/env bash
# Verify the public entry point (K4). Run it after deploy-release.sh with a
# storefront image, in a running session.
#
# - The certificate of the domain is the Google-managed one and valid; port
#   80 does not answer.
# - Path routing: the Medusa prefixes reach the API and every other path the
#   storefront.
# - CORS allows the public origin only.
# - Merchant session: a new Admin user signs in through the public URL, gets
#   a Secure, HttpOnly session cookie and reads its user with that cookie only.
#   The Admin dashboard and one of its assets load.
# - Buyer session: a new customer registers and signs in through the public
#   URL, gets a Secure, HttpOnly session cookie and reads its account with that
#   cookie only. The shop serves the home, catalog and product pages.
#
# The check accounts are k4-check-<time>@b2b-starter.invalid with random
# passwords. At the end, also after a failure, the script removes every
# k4-check user and customer from the database through the API pod. The
# Admin password goes to the API pod on stdin. No check prints a secret.
# The full output goes to output.txt in the session record.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=b2b
ORIGIN="${B2B_PUBLIC_ORIGIN:-https://b2b-starter-48a.site}"
HOST="${ORIGIN#https://}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/verify-public-$STAMP"
mkdir -p "$RECORD"
exec > >(tee "$RECORD/output.txt") 2>&1
WORK="$(mktemp -d)"
failures=0
pass() { printf 'PASS %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*"; failures=$((failures + 1)); }
expect() { if "${@:2}"; then pass "$1"; else fail "$1"; fi; }

[ "${B2B_SKIP_CREDENTIALS:-}" = 1 ] || kube_credentials
k() { kubectl -n "$NS" "$@"; }

# Remove every k4-check Admin user and customer with their identities.
# JavaScript, not shell code.
# shellcheck disable=SC2016
REMOVE_CHECK_ACCOUNTS='const { Client } = require("pg");
const tls = require("tls"), fs = require("fs");
const host = new URL(process.env.DATABASE_URL).hostname;
const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { ca: fs.readFileSync(process.env.DATABASE_CA_CERT_FILE, "utf8"),
  rejectUnauthorized: true, checkServerIdentity: (_n, cert) => tls.checkServerIdentity(host, cert) } });
const pattern = "k4-check-%@b2b-starter.invalid";
(async () => {
  await c.connect();
  await c.query("begin");
  const ids = await c.query("delete from provider_identity where provider = $1 and entity_id like $2 returning auth_identity_id", ["emailpass", pattern]);
  await c.query("delete from auth_identity where id = any($1)", [ids.rows.map((r) => r.auth_identity_id)]);
  const users = await c.query("delete from \"user\" where email like $1", [pattern]);
  const customers = await c.query("delete from customer where email like $1", [pattern]);
  await c.query("commit");
  console.log(users.rowCount + customers.rowCount);
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });'
ACCOUNTS=""
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  if [ -n "$ACCOUNTS" ]; then
    echo "removed check accounts: $(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_ACCOUNTS" 2>&1 || true)"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# get <path> [curl options]: print the status code of a public request.
get() { curl -s -o /dev/null -m 20 -w '%{http_code}' "${@:2}" "$ORIGIN$1" || true; }
# shellcheck disable=SC2329 # called through expect
is() { [ "$1" = "$2" ]; }

echo "== Certificate"
echo | openssl s_client -connect "$HOST:443" -servername "$HOST" 2>/dev/null |
  openssl x509 -noout -subject -issuer -enddate -ext subjectAltName > "$WORK/cert.txt" || true
cat "$WORK/cert.txt"
expect "the certificate names $HOST" grep -q "DNS:$HOST" "$WORK/cert.txt"
expect "Google Trust Services issued the certificate" grep -q "O=Google Trust Services" "$WORK/cert.txt"
expect "curl verifies the certificate chain" curl -fsS -o /dev/null -m 20 "$ORIGIN/health"
state="$(gcloud certificate-manager certificates describe b2b-starter-48a-site --location=global --project="$PROJECT" --format='value(managed.state)')"
expect "Certificate Manager reports the certificate ACTIVE (got $state)" is "$state" ACTIVE
# shellcheck disable=SC2329
port_80_closed() { ! curl -s -o /dev/null -m 8 "http://$HOST/"; }
expect "port 80 does not answer" port_80_closed

echo "== Path routing"
# The API answers /health with OK; the storefront answers HTML.
expect "/health reaches the API" is "$(curl -fsS -m 20 "$ORIGIN/health")" OK
for path in /store/products /admin/users/me /auth/user/emailpass /rbac/roles; do
  code="$(get "$path")"
  # Medusa refuses these without a key or a session: 400 or 401 from the API.
  expect "$path reaches the API ($code)" test "$code" = 400 -o "$code" = 401
done
app_html="$(curl -fsS -m 20 "$ORIGIN/app" || true)"
expect "/app serves the Admin dashboard" grep -q '<div id="medusa"' <<<"$app_html"
for path in / /gb /gb/store /robots.txt; do
  code="$(get "$path" -L)"
  expect "$path reaches the storefront ($code)" is "$code" 200
done
shop_html="$(curl -fsS -m 20 "$ORIGIN/gb" || true)"
expect "/gb is the storefront page" grep -q '/_next/static/' <<<"$shop_html"

echo "== CORS"
allow() { curl -s -o /dev/null -D - -m 20 -X OPTIONS -H "Origin: $1" -H 'Access-Control-Request-Method: GET' "$ORIGIN/store/products" | tr -d '\r' | sed -n 's/^access-control-allow-origin: //Ip'; }
expect "the public origin is allowed" is "$(allow "$ORIGIN")" "$ORIGIN"
expect "another origin is not allowed" is "$(allow https://other.invalid)" ""

# session <token> <jar>: exchange a bearer token for the session cookie.
# shellcheck disable=SC2329 # called through expect
session() {
  curl -fsS -o /dev/null -D "$2.headers" -c "$2" -m 20 -X POST -H "Authorization: Bearer $1" "$ORIGIN/auth/session"
}
# shellcheck disable=SC2329
cookie_flags_ok() { grep -i '^set-cookie: connect.sid=' "$1.headers" | grep -qi 'secure' && grep -i '^set-cookie: connect.sid=' "$1.headers" | grep -qi 'httponly'; }

echo "== Merchant session"
ACCOUNTS=1
EMAIL="k4-check-admin-$(date +%s)@b2b-starter.invalid"
PASSWORD="$(openssl rand -hex 24)"
# The command line is shell code for the pod: $1 and $p expand there.
# shellcheck disable=SC2016
printf '%s\n' "$PASSWORD" | k exec -i deployment/api -- /opt/b2b/entrypoint.sh /bin/sh -c \
  'IFS= read -r p; exec medusa user -e "$1" -p "$p"' sh "$EMAIL" > "$RECORD/create-user.log" 2>&1
TOKEN="$(curl -fsS -m 20 -H 'content-type: application/json' \
  -d "$(jq -n --arg e "$EMAIL" --arg p "$PASSWORD" '{email: $e, password: $p}')" \
  "$ORIGIN/auth/user/emailpass" | jq -er .token)"
expect "the Admin user signs in through $ORIGIN" test -n "$TOKEN"
expect "the Admin session starts" session "$TOKEN" "$WORK/admin.jar"
expect "the Admin session cookie is Secure and HttpOnly" cookie_flags_ok "$WORK/admin.jar"
expect "the Admin session cookie alone reads the user" is \
  "$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/users/me" | jq -r .user.email)" "$EMAIL"
asset="$(grep -oE '/app/assets/[^"]+\.js' <<<"$app_html" | head -1 || true)"
expect "the Admin asset ${asset:-none} loads" is "$(get "${asset:-/app/assets/none.js}")" 200

echo "== Buyer session"
# The publishable key of the sales channel, a browser value. The storefront
# image holds the same key.
# shellcheck disable=SC2016
PK="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "${REMOVE_CHECK_ACCOUNTS%%const pattern*}"'
(async () => { await c.connect();
  const r = await c.query("select token from api_key where type = $1 and revoked_at is null and deleted_at is null order by created_at limit 1", ["publishable"]);
  console.log(r.rows[0] ? r.rows[0].token : ""); await c.end(); })().catch((e) => { console.error(e.message); process.exit(1); });' || true)"
expect "the sales channel has a publishable key" test -n "$PK"
BUYER="k4-check-buyer-$(date +%s)@b2b-starter.invalid"
BUYER_PASSWORD="$(openssl rand -hex 24)"
creds="$(jq -n --arg e "$BUYER" --arg p "$BUYER_PASSWORD" '{email: $e, password: $p}')"
REG="$(curl -fsS -m 20 -H 'content-type: application/json' -d "$creds" "$ORIGIN/auth/customer/emailpass/register" | jq -er .token)"
expect "the buyer registers through $ORIGIN" curl -fsS -o /dev/null -m 20 -H "Authorization: Bearer $REG" \
  -H "x-publishable-api-key: $PK" -H 'content-type: application/json' \
  -d "$(jq -n --arg e "$BUYER" '{email: $e, first_name: "K4", last_name: "Check"}')" "$ORIGIN/store/customers"
BUYER_TOKEN="$(curl -fsS -m 20 -H 'content-type: application/json' -d "$creds" "$ORIGIN/auth/customer/emailpass" | jq -er .token)"
expect "the buyer signs in" test -n "$BUYER_TOKEN"
expect "the buyer session starts" session "$BUYER_TOKEN" "$WORK/buyer.jar"
expect "the buyer session cookie is Secure and HttpOnly" cookie_flags_ok "$WORK/buyer.jar"
expect "the buyer session cookie alone reads the account" is \
  "$(curl -fsS -m 20 -b "$WORK/buyer.jar" -H "x-publishable-api-key: $PK" "$ORIGIN/store/customers/me" | jq -r .customer.email)" "$BUYER"
handle="$(curl -fsS -m 20 -H "x-publishable-api-key: $PK" "$ORIGIN/store/products?limit=1&fields=handle" | jq -r '.products[0].handle')"
expect "the product page /gb/products/$handle loads" is "$(get "/gb/products/$handle")" 200

removed="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_ACCOUNTS")"
ACCOUNTS=""
expect "removed the check user and customer ($removed)" test "$removed" -ge 2

echo "failures=$failures" | tee "$RECORD/summary.txt"
exit "$failures"
