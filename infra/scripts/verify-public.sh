#!/usr/bin/env bash
# Verify the public entry point (K4). Run it after deploy-release.sh with a
# storefront image, in a running session.
#
# - The certificate of the domain is the Google-managed one and valid; port
#   80 does not answer. TLS 1.2 and 1.3 connect. The server refuses TLS 1.0
#   and 1.1 with the protocol_version alert, and the HTTPS proxy of the
#   Gateway uses the SSL policy b2b-gateway-tls with TLS 1.2 or later.
# - Every response carries HSTS. The storefront does not name its framework
#   and allows framing by its own origin only.
# - Path routing: the Medusa prefixes reach the API and every other path the
#   storefront.
# - CORS allows the public origin only. The files bucket allows the signed
#   PUT of a product import from the public origin only.
# - Merchant session: a new Admin user signs in through the public URL, gets
#   a Secure, HttpOnly session cookie and reads its user with that cookie only.
#   The Admin dashboard and one of its assets load.
# - Product import: the check Admin user gets the signed upload URL that the
#   Admin import dialog uses, sends a small CSV to the files bucket with the
#   public origin, as the browser does, and imports one draft check product.
# - Buyer session: a new customer registers and signs in through the public
#   URL, gets a Secure, HttpOnly session cookie and reads its account with that
#   cookie only. The shop serves the home, catalog and product pages.
# - Quote detail: the buyer puts a product in a cart and requests a quote. The
#   buyer reads it through the Store API and the storefront quote page, and the
#   merchant reads it through the Admin API. The merchant then deletes its
#   draft order.
#
# The check accounts are k4-check-<time>@b2b-starter.invalid with random
# passwords. At the end, also after a failure, the script removes the check
# data:
# - The check Admin user deletes each k4-check-import product and the import
#   CSV through the Admin API. The script prints each one that is left.
# - The check Admin user deletes each draft order of a check customer through
#   the Admin API. If it cannot, the script prints the ID of each draft order
#   that is left. Delete it with DELETE /admin/draft-orders/<ID> and an Admin
#   session, or in the Admin dashboard.
# - Through the API pod, one database transaction removes every k4-check user
#   and customer, the quotes of those customers, and the carts of those
#   customers with their line items and links.
# Passwords and tokens go to curl on stdin or
# in files of a private directory, never on a command line. The Admin
# password goes to the API pod on stdin. No check prints a secret.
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

# The scripts below are JavaScript for node in the API pod, not shell code.
# DB_CLIENT: a database client that verifies the server certificate.
# shellcheck disable=SC2016
DB_CLIENT='const { Client } = require("pg");
const tls = require("tls"), fs = require("fs");
const host = new URL(process.env.DATABASE_URL).hostname;
const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { ca: fs.readFileSync(process.env.DATABASE_CA_CERT_FILE, "utf8"),
  rejectUnauthorized: true, checkServerIdentity: (_n, cert) => tls.checkServerIdentity(host, cert) } });
const pattern = "k4-check-%@b2b-starter.invalid";
'
# Print the IDs of the draft orders of the k4-check customers that are not
# deleted.
# shellcheck disable=SC2016
LIST_CHECK_DRAFT_ORDERS="$DB_CLIENT"'(async () => {
  await c.connect();
  const r = await c.query("select o.id from \"order\" o join customer cu on cu.id = o.customer_id where cu.email like $1 and o.is_draft_order and o.deleted_at is null", [pattern]);
  console.log(r.rows.map((x) => x.id).join(" "));
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });'
# Remove every k4-check Admin user and customer with their identities, the
# quotes of those customers, and the carts of those customers. Medusa links
# and some modules keep a cart in a cart_id column: remove those rows of
# every table. The line items, their adjustments and tax lines, and the
# shipping methods go with the cart (on delete cascade). Print the number of
# removed users and customers, then the number of removed carts.
# shellcheck disable=SC2016
REMOVE_CHECK_ACCOUNTS="$DB_CLIENT"'(async () => {
  await c.connect();
  await c.query("begin");
  const ids = await c.query("delete from provider_identity where provider = $1 and entity_id like $2 returning auth_identity_id", ["emailpass", pattern]);
  await c.query("delete from auth_identity where id = any($1)", [ids.rows.map((r) => r.auth_identity_id)]);
  const quotes = await c.query("select q.id, q.draft_order_id from quote q join customer cu on cu.id = q.customer_id where cu.email like $1", [pattern]);
  const quoteIds = quotes.rows.map((r) => r.id);
  await c.query("delete from message where quote_id = any($1)", [quoteIds]);
  await c.query("delete from quote_revision where quote_id = any($1)", [quoteIds]);
  await c.query("delete from quote where id = any($1)", [quoteIds]);
  const left = await c.query("select id from \"order\" where id = any($1) and deleted_at is null", [quotes.rows.map((r) => r.draft_order_id)]);
  if (left.rows.length) console.error("draft orders of check quotes left, delete each with DELETE /admin/draft-orders/<ID>: " + left.rows.map((r) => r.id).join(" "));
  const carts = await c.query("select ca.id, ca.shipping_address_id, ca.billing_address_id from cart ca left join customer cu on cu.id = ca.customer_id where cu.email like $1 or ca.email like $1", [pattern]);
  const cartIds = carts.rows.map((r) => r.id);
  const tables = await c.query("select c.table_name from information_schema.columns c join pg_tables t on t.schemaname = c.table_schema and t.tablename = c.table_name where c.table_schema = current_schema() and c.column_name = $1 order by 1", ["cart_id"]);
  for (const { table_name } of tables.rows) await c.query("delete from \"" + table_name + "\" where cart_id = any($1)", [cartIds]);
  const removedCarts = await c.query("delete from cart where id = any($1)", [cartIds]);
  await c.query("delete from cart_address where id = any($1)", [carts.rows.flatMap((r) => [r.shipping_address_id, r.billing_address_id]).filter(Boolean)]);
  const users = await c.query("delete from \"user\" where email like $1", [pattern]);
  const customers = await c.query("delete from customer where email like $1", [pattern]);
  await c.query("commit");
  console.log(users.rowCount + customers.rowCount, removedCarts.rowCount);
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });'
ACCOUNTS=""
# Delete the draft orders of the check customers through the Admin API with
# the session of the check Admin user. Print the ID of each draft order that
# is left.
remove_check_draft_orders() {
  local ids id deleted
  if ! ids="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$LIST_CHECK_DRAFT_ORDERS")"; then
    echo "cannot list the draft orders of the check customers"
    return 0
  fi
  for id in $ids; do
    deleted=""
    if [ -s "$WORK/admin.jar" ]; then
      deleted="$(curl -fsS -m 30 -X DELETE -b "$WORK/admin.jar" "$ORIGIN/admin/draft-orders/$id" | jq -r .deleted || true)"
    fi
    if [ "$deleted" = true ]; then
      echo "deleted the draft order $id of a check customer"
    else
      echo "draft order $id of a check customer left: delete it with DELETE /admin/draft-orders/$id and an Admin session"
    fi
  done
}
# Delete the k4-check-import products and the uploaded import CSV through
# the Admin API with the session of the check Admin user. Print each one
# that is left.
IMPORT_FILE=""
remove_check_import() {
  local ids id deleted
  [ -s "$WORK/admin.jar" ] || { echo "no Admin session: delete the k4-check-import products in the Admin"; return 0; }
  ids="$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/products?q=k4-check-import&limit=100&fields=id,handle" |
    jq -r '.products[] | select(.handle | startswith("k4-check-import-")) | .id' || echo unknown)"
  for id in $ids; do
    deleted="$(curl -fsS -m 30 -X DELETE -b "$WORK/admin.jar" "$ORIGIN/admin/products/$id" | jq -r .deleted || true)"
    if [ "$deleted" = true ]; then echo "deleted the check product $id"; else echo "check product $id left: delete it in the Admin"; fi
  done
  if [ -n "$IMPORT_FILE" ]; then
    deleted="$(curl -fsS -m 30 -X DELETE -b "$WORK/admin.jar" "$ORIGIN/admin/uploads/$(jq -rn --arg k "$IMPORT_FILE" '$k | @uri')" | jq -r .deleted || true)"
    if [ "$deleted" = true ]; then echo "deleted the import file $IMPORT_FILE"; else echo "import file $IMPORT_FILE left in the files bucket"; fi
    IMPORT_FILE=""
  fi
}
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  if [ -n "$ACCOUNTS" ]; then
    remove_check_import
    remove_check_draft_orders
    echo "removed check accounts and carts: $(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_ACCOUNTS" 2>&1 || true)"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# Secrets go to curl in files of $WORK (mode 700) or on stdin.
# auth_header <name> <token>: write the Authorization header file.
auth_header() { umask 077; printf 'Authorization: Bearer %s\n' "$2" > "$WORK/$1.auth"; }
# post <path> <JSON> [curl options]: POST the JSON from stdin and print the
# response body.
post() { curl -fsS -m 30 -H 'content-type: application/json' --data-binary @- "${@:3}" "$ORIGIN$1" <<<"$2"; }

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
# tls <version>: the outcome when the client offers only <version> and every
# cipher (see tls_outcome in lib.sh).
tls() {
  { openssl s_client -brief -connect "$HOST:443" -servername "$HOST" "-$1" -cipher 'DEFAULT:@SECLEVEL=0' </dev/null 2>&1 || true; } |
    tls_outcome
}
for version in tls1_2:TLSv1.2 tls1_3:TLSv1.3; do
  got="$(tls "${version%%:*}")"
  expect "${version%%:*} connects ($got)" is "$got" "${version#*:}"
done
# "unknown" means that the local openssl failed without a server alert, for
# example because it cannot offer the version. That is not a refusal.
for version in tls1 tls1_1; do
  got="$(tls "$version")"
  expect "the server refuses $version with the protocol_version alert ($got)" is "$got" refused
done
# The SSL policy of the HTTPS proxy of the Gateway sets the minimum version.
# This check does not depend on the TLS versions of the local openssl.
proxy_policies="$(gcloud compute target-https-proxies list --project="$PROJECT" --filter='name~^gkegw' --format='value(sslPolicy.basename())' || true)"
expect "the HTTPS proxy of the Gateway uses the SSL policy b2b-gateway-tls (${proxy_policies:-none})" \
  is "$(sort -u <<<"$proxy_policies")" b2b-gateway-tls
min_tls="$(gcloud compute ssl-policies describe b2b-gateway-tls --project="$PROJECT" --format='value(minTlsVersion)' || true)"
expect "the SSL policy b2b-gateway-tls requires TLS 1.2 or later (${min_tls:-none})" is "$min_tls" TLS_1_2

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

echo "== Response headers"
# header <path> <name>: the value of a response header, or nothing.
header() { curl -s -o /dev/null -D - -m 20 "$ORIGIN$1" | tr -d '\r' | sed -n "s/^$2: //Ip" | head -1; }
for path in / /gb /health /store/products /app; do
  expect "HSTS on $path" is "$(header "$path" strict-transport-security)" max-age=31536000
done
expect "the storefront does not send x-powered-by" is "$(header /gb x-powered-by)" ""
expect "the storefront allows framing by its own origin only" is "$(header /gb content-security-policy)" "frame-ancestors 'self'"

echo "== CORS"
allow() { curl -s -o /dev/null -D - -m 20 -X OPTIONS -H "Origin: $1" -H 'Access-Control-Request-Method: GET' "$ORIGIN/store/products" | tr -d '\r' | sed -n 's/^access-control-allow-origin: //Ip'; }
expect "the public origin is allowed" is "$(allow "$ORIGIN")" "$ORIGIN"
expect "another origin is not allowed" is "$(allow https://other.invalid)" ""
# files_allow <origin>: the CORS answer of the files bucket to the preflight of
# a signed product import upload, such as the Admin sends (I5).
files_allow() {
  curl -s -o /dev/null -D - -m 20 -X OPTIONS -H "Origin: $1" -H 'Access-Control-Request-Method: PUT' \
    -H 'Access-Control-Request-Headers: content-type' "https://storage.googleapis.com/$PROJECT-files/private-files/preflight.csv" |
    tr -d '\r' | sed -En 's/^access-control-allow-(origin|methods|headers): /\1=/Ip' | sort | paste -sd ' ' -
}
expect "the files bucket allows the signed PUT from the public origin" is \
  "$(files_allow "$ORIGIN")" "headers=Content-Type methods=PUT origin=$ORIGIN"
expect "the files bucket allows no other origin" is "$(files_allow https://other.invalid)" ""

# session <name>: exchange the bearer token of <name> for the session cookie
# in $WORK/<name>.jar.
# shellcheck disable=SC2329 # called through expect
session() {
  curl -fsS -o /dev/null -D "$WORK/$1.jar.headers" -c "$WORK/$1.jar" -m 20 -X POST -H @"$WORK/$1.auth" "$ORIGIN/auth/session"
}
# shellcheck disable=SC2329
cookie_flags_ok() { grep -i '^set-cookie: connect.sid=' "$WORK/$1.jar.headers" | grep -qi 'secure' && grep -i '^set-cookie: connect.sid=' "$WORK/$1.jar.headers" | grep -qi 'httponly'; }

echo "== Merchant session"
ACCOUNTS=1
EMAIL="k4-check-admin-$(date +%s)@b2b-starter.invalid"
PASSWORD="$(openssl rand -hex 24)"
# The command line is shell code for the pod: $1 and $p expand there.
# shellcheck disable=SC2016
printf '%s\n' "$PASSWORD" | k exec -i deployment/api -- /opt/b2b/entrypoint.sh /bin/sh -c \
  'IFS= read -r p; exec medusa user -e "$1" -p "$p"' sh "$EMAIL" > "$RECORD/create-user.log" 2>&1
TOKEN="$(post /auth/user/emailpass "$(P="$PASSWORD" jq -n --arg e "$EMAIL" '{email: $e, password: env.P}')" | jq -er .token)"
expect "the Admin user signs in through $ORIGIN" test -n "$TOKEN"
auth_header admin "$TOKEN"
expect "the Admin session starts" session admin
expect "the Admin session cookie is Secure and HttpOnly" cookie_flags_ok admin
expect "the Admin session cookie alone reads the user" is \
  "$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/users/me" | jq -r .user.email)" "$EMAIL"
asset="$(grep -oE '/app/assets/[^"]+\.js' <<<"$app_html" | head -1 || true)"
expect "the Admin asset ${asset:-none} loads" is "$(get "${asset:-/app/assets/none.js}")" 200

echo "== Product import"
# The steps of the Admin import dialog (JS SDK createImport): a signed upload
# URL, a browser PUT of the CSV to the files bucket, the import and its
# confirmation. curl sends the Origin and Content-Type that the browser sends.
IMPORT_HANDLE="k4-check-import-$(date +%s)"
printf 'Product Handle,Product Title,Product Status,Product Discountable,Variant Title,Variant Allow Backorder,Variant Manage Inventory,Variant Price EUR,Variant Option 1 Name,Variant Option 1 Value\n%s,%s,draft,TRUE,One Size,FALSE,FALSE,10,Size,One Size\n' \
  "$IMPORT_HANDLE" "$IMPORT_HANDLE" > "$WORK/import.csv"
size="$(wc -c < "$WORK/import.csv" | tr -d ' ')"
upload="$(post /admin/uploads/presigned-urls "$(jq -n --argjson s "$size" '{originalname: "k4-check-import.csv", mime_type: "text/csv", size: $s}')" -b "$WORK/admin.jar" || true)"
IMPORT_FILE="$(jq -r '.filename // empty' <<<"$upload")"
upload_url="$(jq -r '.url // empty' <<<"$upload")"
expect "the Admin gets a signed upload URL of the files bucket" grep -q "^https://storage.googleapis.com/$PROJECT-files/" <<<"$upload_url"
# cors_origin <method> [curl options]: the allowed origin of a request with
# the public Origin to the signed URL.
cors_origin() {
  curl -s -o /dev/null -D - -m 30 -X "$1" -H "Origin: $ORIGIN" "${@:2}" "$upload_url" | tr -d '\r' | sed -n 's/^access-control-allow-origin: //Ip'
}
expect "the files bucket allows the preflight of the signed PUT" is \
  "$(cors_origin OPTIONS -H 'Access-Control-Request-Method: PUT' -H 'Access-Control-Request-Headers: content-type')" "$ORIGIN"
put_code="$(curl -s -o /dev/null -D "$WORK/put.headers" -w '%{http_code}' -m 30 -X PUT -H "Origin: $ORIGIN" -H 'Content-Type: text/csv' \
  --data-binary @"$WORK/import.csv" "$upload_url" || true)"
expect "the signed PUT of the CSV succeeds ($put_code)" is "$put_code" 200
expect "the PUT response allows the public origin" is \
  "$(tr -d '\r' < "$WORK/put.headers" | sed -n 's/^access-control-allow-origin: //Ip')" "$ORIGIN"
import="$(post /admin/products/imports "$(jq -n --arg k "$IMPORT_FILE" --argjson s "$size" \
  '{file_key: $k, originalname: "k4-check-import.csv", extension: "csv", size: $s, mime_type: "text/csv"}')" -b "$WORK/admin.jar" || true)"
transaction="$(jq -r '.transaction_id // empty' <<<"$import")"
expect "the import reads one new product from the CSV" is "$(jq -r '.summary.toCreate' <<<"$import")" 1
expect "the import is confirmed" post "/admin/products/imports/$transaction/confirm" '{}' -o /dev/null -b "$WORK/admin.jar"
imported=""
for _ in $(seq 1 30); do
  imported="$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/products?handle=$IMPORT_HANDLE&fields=id,status" | jq -r '.products[0].status // empty' || true)"
  [ -n "$imported" ] && break
  sleep 2
done
expect "the import creates the draft product $IMPORT_HANDLE ($imported)" is "$imported" draft
remove_check_import
expect "the check product is deleted" is \
  "$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/products?handle=$IMPORT_HANDLE&fields=id" | jq -r '.products | length')" 0

echo "== Buyer session"
# The publishable key of the sales channel, a browser value. The storefront
# image holds the same key.
# shellcheck disable=SC2016
PK="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$DB_CLIENT"'
(async () => { await c.connect();
  const r = await c.query("select token from api_key where type = $1 and revoked_at is null and deleted_at is null order by created_at limit 1", ["publishable"]);
  console.log(r.rows[0] ? r.rows[0].token : ""); await c.end(); })().catch((e) => { console.error(e.message); process.exit(1); });' || true)"
expect "the sales channel has a publishable key" test -n "$PK"
BUYER="k4-check-buyer-$(date +%s)@b2b-starter.invalid"
BUYER_PASSWORD="$(openssl rand -hex 24)"
creds="$(P="$BUYER_PASSWORD" jq -n --arg e "$BUYER" '{email: $e, password: env.P}')"
PKH=(-H "x-publishable-api-key: $PK")
auth_header registration "$(post /auth/customer/emailpass/register "$creds" | jq -er .token)"
expect "the buyer registers through $ORIGIN" post /store/customers \
  "$(jq -n --arg e "$BUYER" '{email: $e, first_name: "K4", last_name: "Check"}')" -o /dev/null -H @"$WORK/registration.auth" "${PKH[@]}"
BUYER_TOKEN="$(post /auth/customer/emailpass "$creds" | jq -er .token)"
expect "the buyer signs in" test -n "$BUYER_TOKEN"
auth_header buyer "$BUYER_TOKEN"
expect "the buyer session starts" session buyer
expect "the buyer session cookie is Secure and HttpOnly" cookie_flags_ok buyer
expect "the buyer session cookie alone reads the account" is \
  "$(curl -fsS -m 20 -b "$WORK/buyer.jar" "${PKH[@]}" "$ORIGIN/store/customers/me" | jq -r .customer.email)" "$BUYER"
handle="$(curl -fsS -m 20 "${PKH[@]}" "$ORIGIN/store/products?limit=1&fields=handle" | jq -r '.products[0].handle')"
expect "the product page /gb/products/$handle loads" is "$(get "/gb/products/$handle")" 200

echo "== Quote detail"
region="$(curl -fsS -m 20 "${PKH[@]}" "$ORIGIN/store/regions" | jq -r '.regions[0].id')"
# A variant that the cart accepts: in stock, without inventory management or
# with backorders.
variant="$(curl -fsS -m 20 "${PKH[@]}" "$ORIGIN/store/products?limit=50&region_id=$region&fields=*variants,+variants.inventory_quantity" |
  jq -r '[.products[].variants[] | select(.manage_inventory == false or .allow_backorder == true or (.inventory_quantity // 0) > 0)][0].id')"
expect "a product variant can be ordered ($variant)" test -n "$variant" -a "$variant" != null
cart="$(post /store/carts "$(jq -n --arg r "$region" '{region_id: $r}')" -H @"$WORK/buyer.auth" "${PKH[@]}" | jq -r .cart.id)"
expect "the buyer adds the variant to a cart ($cart)" post "/store/carts/$cart/line-items" \
  "$(jq -n --arg v "$variant" '{variant_id: $v, quantity: 1}')" -o /dev/null -H @"$WORK/buyer.auth" "${PKH[@]}"
quote="$(post /store/quotes "$(jq -n --arg c "$cart" '{cart_id: $c}')" -H @"$WORK/buyer.auth" "${PKH[@]}" | jq -r .quote.id)"
expect "the buyer requests a quote ($quote)" test -n "$quote" -a "$quote" != null
expect "the buyer reads the quote through the Store API" is \
  "$(curl -fsS -m 20 -H @"$WORK/buyer.auth" "${PKH[@]}" "$ORIGIN/store/quotes/$quote" | jq -r .quote.id)" "$quote"
# The storefront reads the buyer token from its _medusa_jwt cookie.
umask 077
printf '%s\tFALSE\t/\tTRUE\t0\t_medusa_jwt\t%s\n' "$HOST" "$BUYER_TOKEN" > "$WORK/storefront.jar"
quote_page="$(curl -fsS -m 30 -b "$WORK/storefront.jar" "$ORIGIN/gb/account/quotes/details/$quote" || true)"
# The page renders the quote number, #<display id of the draft order>, only
# when it could read the quote. The quote ID itself is in every page's route
# data, so it proves nothing.
expect "the storefront quote page /gb/account/quotes/details/$quote renders the quote" grep -qE '#<span>[0-9]+</span>' <<<"$quote_page"
anonymous_code="$(get "/gb/account/quotes/details/$quote")"
anonymous_page="$(curl -s -m 30 "$ORIGIN/gb/account/quotes/details/$quote" || true)"
expect "without the buyer session the quote page is not found ($anonymous_code)" test "$anonymous_code" = 404 -a "$(grep -cE '#<span>[0-9]+</span>' <<<"$anonymous_page" || true)" = 0
admin_quote="$(curl -fsS -m 20 -b "$WORK/admin.jar" "$ORIGIN/admin/quotes/$quote" || true)"
expect "the merchant reads the quote through the Admin API" is "$(jq -r .quote.id <<<"$admin_quote")" "$quote"
draft="$(jq -r .quote.draft_order_id <<<"$admin_quote")"
expect "the merchant deletes the draft order $draft of the quote" is \
  "$(curl -fsS -m 30 -X DELETE -b "$WORK/admin.jar" "$ORIGIN/admin/draft-orders/$draft" | jq -r .deleted)" true

remove_check_draft_orders
removed="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_ACCOUNTS")"
ACCOUNTS=""
read -r removed_accounts removed_carts <<<"$removed"
expect "removed the check user and customer ($removed_accounts)" test "${removed_accounts:-0}" -ge 2
expect "removed the check cart ($removed_carts)" test "${removed_carts:-0}" -ge 1

echo "failures=$failures" | tee "$RECORD/summary.txt"
exit "$failures"
