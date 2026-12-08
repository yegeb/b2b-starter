#!/usr/bin/env bash
# Verify the backend release in the cluster (K3). Run it after
# deploy-release.sh in a running session.
#
# - The migration Job of the deployed digest succeeded.
# - The API and the worker have all replicas ready on that digest, each with
#   its own Kubernetes and Google service account. No Service selects the
#   worker. The script waits up to READY_WAIT_SECONDS (default 300) for the
#   replicas, because the HPA and the cluster autoscaler can still move API
#   pods after a load run (#69).
# - The API and the worker reach PostgreSQL and Redis. A pod with the
#   storefront label and a pod without a component label in namespace b2b
#   reach neither port.
# - The worker consumes an event that the API emits: an Admin product update
#   gives "Processing product.updated" in the worker log and not in the API
#   log. The check signs in with a new Admin user, k3-check-<time>@b2b-starter.invalid,
#   with a random password. Medusa does not let a user delete itself, so at
#   the end, also after a failure, the script removes every k3-check user from
#   the database through the API pod, and checks that the sign-in fails.
# - The worker consumes an event emitted while it was stopped, after it starts
#   again, and the API serves again after a restart.
# - Every namespace other than the GKE system namespaces has a default-deny
#   egress policy. The firewall lets the whole pods range reach PostgreSQL and
#   Redis, so a namespace without one could reach both ports.
# - Every kube-system pod that the cluster autoscaler must evict to drain a
#   node has exactly one disruption budget (#69). Without one the node cannot
#   drain, and with two every eviction of the pod is refused. A GKE upgrade
#   can add a system Deployment that kube-system-pdbs.yaml does not cover.
#
# The full output goes to output.txt in the session record.
#
# No check prints a secret. The check password goes to the API pod on stdin,
# so it is not in a Kubernetes API request or in a local process list. It is
# in the argument list of the short `medusa user` process in the pod.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=b2b
PORT="${B2B_VERIFY_PORT:-26510}"
API="http://127.0.0.1:$PORT"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/verify-release-$STAMP"
mkdir -p "$RECORD"
exec > >(tee "$RECORD/output.txt") 2>&1
failures=0
pass() { printf 'PASS %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*"; failures=$((failures + 1)); }
expect() { if "${@:2}"; then pass "$1"; else fail "$1"; fi; }

READY_WAIT_SECONDS="${READY_WAIT_SECONDS:-300}"
if ! [[ "$READY_WAIT_SECONDS" =~ ^[0-9]+$ ]]; then
  echo "READY_WAIT_SECONDS must be a whole number of seconds, not '$READY_WAIT_SECONDS'." >&2
  exit 2
fi

[ "${B2B_SKIP_CREDENTIALS:-}" = 1 ] || kube_credentials
k() { kubectl -n "$NS" "$@"; }

# Remove every check user: its email and password identity, its auth identity
# and the user row. The API pod runs it with the runtime role, which has
# DML rights only. It prints the number of users removed.
# JavaScript, not shell code.
# shellcheck disable=SC2016
REMOVE_CHECK_USERS='const { Client } = require("pg");
const tls = require("tls"), fs = require("fs");
const host = new URL(process.env.DATABASE_URL).hostname;
const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { ca: fs.readFileSync(process.env.DATABASE_CA_CERT_FILE, "utf8"),
  rejectUnauthorized: true, checkServerIdentity: (_n, cert) => tls.checkServerIdentity(host, cert) } });
const pattern = "k3-check-%@b2b-starter.invalid";
(async () => {
  await c.connect();
  await c.query("begin");
  const ids = await c.query("delete from provider_identity where provider = $1 and entity_id like $2 returning auth_identity_id", ["emailpass", pattern]);
  await c.query("delete from auth_identity where id = any($1)", [ids.rows.map((r) => r.auth_identity_id)]);
  const users = await c.query("delete from \"user\" where email like $1", [pattern]);
  await c.query("commit");
  console.log(users.rowCount);
  await c.end();
})().catch((e) => { console.error(e.message); process.exit(1); });'

PF_PID=""
WORKER_REPLICAS=""
USER_CREATED=""
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  if [ -n "$WORKER_REPLICAS" ]; then
    echo "restoring $WORKER_REPLICAS worker replicas"
    k scale deployment/worker --replicas="$WORKER_REPLICAS" >/dev/null 2>&1 || true
  fi
  if [ -n "$USER_CREATED" ]; then
    echo "removed check users: $(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_USERS" 2>&1 || true)"
  fi
  [ -z "$PF_PID" ] || kill "$PF_PID" 2>/dev/null || true
  k delete pod k3-probe-storefront k3-probe-unlabeled --ignore-not-found --wait=false >/dev/null 2>&1 || true
}
trap cleanup EXIT

# Checks with values from the cluster, without putting them in shell code.
# shellcheck disable=SC2329 # called through expect
# ready_ok <replicas line>: at least one replica, every replica ready and
# updated, no pod of an older revision, and a status of the current spec.
# The readyReplicas count includes ready pods of an older revision, so a
# half-rolled-out Deployment can have as many ready pods as it wants.
ready_ok() {
  [[ "$1" =~ ^([1-9][0-9]*)/([0-9]+)\ ready,\ ([0-9]+)\ updated,\ ([0-9]+)\ in\ all,\ generation\ ([0-9]+)/([0-9]+)$ ]] &&
    [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[2]}" ] && [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[3]}" ] &&
    [ "${BASH_REMATCH[1]}" = "${BASH_REMATCH[4]}" ] && [ "${BASH_REMATCH[5]}" = "${BASH_REMATCH[6]}" ]
}
# shellcheck disable=SC2329
email_ok() { [[ "$1" == "b2b-$2@"*.iam.gserviceaccount.com ]]; }
# shellcheck disable=SC2329
no_worker_selector() { ! grep -q '"worker"' "$1"; }
# shellcheck disable=SC2329
refused() { [[ "$1" =~ ^(timed\ out|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET)$ ]]; }

echo "== Release"
RELEASE_ID="$(k get deployment api -o jsonpath='{.metadata.labels.b2b-starter/release}')"
IMAGE="$(k get deployment api -o jsonpath='{.spec.template.spec.containers[0].image}')"
echo "release $RELEASE_ID, image $IMAGE"
expect "migration Job migrate-$RELEASE_ID succeeded" \
  test "$(k get job "migrate-$RELEASE_ID" -o jsonpath='{.status.succeeded}')" = 1
k get job "migrate-$RELEASE_ID" -o jsonpath='{.status.startTime} {.status.completionTime}{"\n"}' | tee "$RECORD/migration-times.txt"

echo "== Workloads"
k get deployments,pods,services -o wide | tee "$RECORD/workloads.txt"
# The HPA and the cluster autoscaler can still move API pods after a load
# run: a pod that a node scale-down evicted is not ready for about a minute,
# and the release of 5 December 22:47Z failed "api ready replicas 11/12" on
# that (#69). So read the replicas every 5 s until they are ready, for up to
# READY_WAIT_SECONDS for both workloads together, and judge the last reading.
# A failed read is retried: it does not stop the script.
replicas() {
  local line
  line="$(k get deployment "$1" -o jsonpath='{.status.readyReplicas}/{.spec.replicas} ready, {.status.updatedReplicas} updated, {.status.replicas} in all, generation {.status.observedGeneration}/{.metadata.generation}' --request-timeout=20s)" ||
    line="not readable"
  echo "$line"
}
waited=0
for workload in api worker; do
  ready="$(replicas "$workload")"
  while ! ready_ok "$ready" && [ "$waited" -lt "$READY_WAIT_SECONDS" ]; do
    sleep 5
    waited=$((waited + 5))
    ready="$(replicas "$workload")"
  done
  late=""
  ready_ok "$ready" || late="; still not ready after $waited s"
  expect "$workload has every replica ready on the current revision ($ready$late)" ready_ok "$ready"
  expect "$workload runs the release image" \
    test "$(k get deployment "$workload" -o jsonpath='{.spec.template.spec.containers[0].image}')" = "$IMAGE"
  expect "$workload uses service account $workload" \
    test "$(k get deployment "$workload" -o jsonpath='{.spec.template.spec.serviceAccountName}')" = "$workload"
  email="$(k exec "deployment/$workload" -- node -e \
    'fetch("http://169.254.169.254/computeMetadata/v1/instance/service-accounts/default/email",{headers:{"Metadata-Flavor":"Google"}}).then(r=>r.text()).then(t=>console.log(t))' 2>&1 || true)"
  expect "$workload acts as Google service account $email" email_ok "$email" "$workload"
done
selectors="$(k get services -o jsonpath='{range .items[*]}{.metadata.name}={.spec.selector}{"\n"}{end}')"
echo "$selectors" > "$RECORD/service-selectors.txt"
expect "no Service selects the worker" no_worker_selector "$RECORD/service-selectors.txt"

echo "== Namespaces"
# A namespace is guarded when one of its policies selects every pod, lists
# Egress and allows no egress. GKE system namespaces are not checked.
unguarded="$(kubectl get namespaces -o jsonpath='{range .items[*]}{.metadata.name}{"\n"}{end}' |
  grep -v -E '^(kube-|gke-|gmp-)' | while read -r ns; do
    kubectl -n "$ns" get networkpolicies -o json |
      jq -e 'any(.items[]; .spec.podSelector == {} and (.spec.policyTypes | index("Egress")) and ((.spec.egress // []) | length) == 0)' >/dev/null ||
      echo "$ns"
  done)"
expect "every application namespace denies egress by default${unguarded:+ (missing: $(echo "$unguarded" | tr '\n' ' '))}" test -z "$unguarded"

echo "== kube-system budgets"
# The autoscaler does not move DaemonSet pods or static pods (owner Node).
# Every other kube-system pod needs one budget from kube-system-pdbs.yaml.
uncovered="$(jq -rs '.[1].items as $pdbs | .[0].items[]
  | select(any(.metadata.ownerReferences[]?; .kind == "DaemonSet" or .kind == "Node") | not)
  | .metadata as $m
  | ([$pdbs[] | select((.spec.selector.matchLabels // {}) | to_entries | all(.value == $m.labels[.key]))] | length) as $n
  | select($n != 1) | "\($m.name) (\($n) budgets)"' \
  <(kubectl -n kube-system get pods -o json) <(kubectl -n kube-system get poddisruptionbudgets -o json))" ||
  uncovered="the pods or budgets could not be read"
expect "every movable kube-system pod has one disruption budget${uncovered:+ (not: $(echo "$uncovered" | tr '\n' ' '))}" test -z "$uncovered"

echo "== Data ports"
PG_HOST="$(tf "$PERSISTENT_ROOT" output -raw postgres_host)"
REDIS_HOST="$(tf "$PERSISTENT_ROOT" output -raw redis_host)"
# tcp_probe <host> <port>: node script that prints open or the error and
# exits 0 only when the connection opens within 5 s.
tcp_probe() {
  printf 'const s=require("net").connect(%s,"%s");s.setTimeout(5000);' "$2" "$1"
  printf 's.on("connect",()=>{console.log("open");s.destroy()});'
  printf 's.on("timeout",()=>{console.log("timed out");process.exit(1)});'
  printf 's.on("error",e=>{console.log(e.code);process.exit(1)});'
}
for workload in api worker; do
  # The Google API clients connect by name, so name resolution is part of
  # every Cloud Storage, Pub/Sub and IAM call.
  expect "$workload resolves storage.googleapis.com" k exec "deployment/$workload" -- node -e \
    'require("dns").lookup("storage.googleapis.com",e=>process.exit(e?1:0))'
  expect "$workload reaches PostgreSQL $PG_HOST:5432" k exec "deployment/$workload" -- node -e "$(tcp_probe "$PG_HOST" 5432)"
  expect "$workload reaches Redis $REDIS_HOST:6379" k exec "deployment/$workload" -- node -e "$(tcp_probe "$REDIS_HOST" 6379)"
  # The cache Redis server of the Caching Module (#305).
  expect "$workload reaches the cache Redis $REDIS_HOST:6380" k exec "deployment/$workload" -- node -e "$(tcp_probe "$REDIS_HOST" 6380)"
done
probe_pod() {
  # probe_pod <name> <labels as JSON>: a pod with the backend image, no
  # service account token and no secret.
  k apply -f - >/dev/null <<EOF
{"apiVersion": "v1", "kind": "Pod",
 "metadata": {"name": "$1", "labels": $2},
 "spec": {"restartPolicy": "Never", "automountServiceAccountToken": false,
  "securityContext": {"runAsNonRoot": true, "runAsUser": 1000, "seccompProfile": {"type": "RuntimeDefault"}},
  "containers": [{"name": "probe", "image": "$IMAGE", "command": ["sleep", "600"],
   "resources": {"requests": {"cpu": "10m", "memory": "64Mi"}},
   "securityContext": {"allowPrivilegeEscalation": false, "capabilities": {"drop": ["ALL"]}}}]}}
EOF
}
# The network policies select pods by component. The probe pods do not carry
# app.kubernetes.io/part-of, so no Service selects them.
probe_pod k3-probe-storefront '{"app.kubernetes.io/component": "storefront"}'
probe_pod k3-probe-unlabeled '{"b2b-starter/check": "k3"}'
k wait --for=condition=Ready pod/k3-probe-storefront pod/k3-probe-unlabeled --timeout=5m >/dev/null
for pod in k3-probe-storefront k3-probe-unlabeled; do
  for target in "$PG_HOST 5432" "$REDIS_HOST 6379" "$REDIS_HOST 6380"; do
    # shellcheck disable=SC2086
    result="$(k exec "$pod" -- node -e "$(tcp_probe $target)" 2>/dev/null || true)"
    # Only a probe result proves a refused connection: a failed exec prints
    # nothing and fails the check.
    expect "$pod cannot reach ${target/ /:} (${result:-no probe result})" refused "$result"
  done
done

echo "== HTTPS egress (#185)"
# Google API names resolve to private.googleapis.com, 199.36.153.8/30, in the
# VPC, and the API and the worker reach only that range on 443.
for workload in api worker; do
  expect "$workload resolves storage.googleapis.com to 199.36.153.8/30" k exec "deployment/$workload" -- node -e \
    'require("dns").lookup("storage.googleapis.com",{all:true},(e,a)=>process.exit(!e&&a.length&&a.every(x=>/^199\.36\.153\.(8|9|10|11)$/.test(x.address))?0:1))'
  expect "$workload reaches storage.googleapis.com:443" k exec "deployment/$workload" -- node -e "$(tcp_probe storage.googleapis.com 443)"
  result="$(k exec "deployment/$workload" -- node -e "$(tcp_probe 1.1.1.1 443)" 2>/dev/null || true)"
  expect "$workload cannot reach a public address outside Google, 1.1.1.1:443 (${result:-no probe result})" refused "$result"
done

echo "== Worker consumption"
# forward_api: forward the API port again and wait for /health. A port-forward
# to the Service stays on one pod, so it breaks when that pod goes away, for
# example when the HPA removes it after a load run.
forward_api() {
  if [ -n "$PF_PID" ]; then
    kill "$PF_PID" 2>/dev/null || true
    # Reap the old forward, so the shell does not report it as terminated.
    wait "$PF_PID" 2>/dev/null || true
  fi
  # kubectl itself in the background, not the k function: $! of a function is
  # a subshell, and killing it would leave kubectl forwarding the port.
  kubectl -n "$NS" port-forward service/api "$PORT:9000" >> "$RECORD/port-forward.log" 2>&1 &
  PF_PID=$!
  for _ in $(seq 1 30); do curl -fsS "$API/health" >/dev/null 2>&1 && break; sleep 1; done
}
forward_api
expect "API /health through the Service" curl -fsS -o /dev/null "$API/health"

EMAIL="k3-check-$(date +%s)@b2b-starter.invalid"
PASSWORD="$(openssl rand -hex 24)"
USER_CREATED=1
# The command line is shell code for the pod: $1 and $p expand there.
# shellcheck disable=SC2016
printf '%s\n' "$PASSWORD" | k exec -i deployment/api -- /opt/b2b/entrypoint.sh /bin/sh -c \
  'IFS= read -r p; exec medusa user -e "$1" -p "$p"' sh "$EMAIL" > "$RECORD/create-user.log" 2>&1
login() {
  curl -fsS -H 'content-type: application/json' \
    -d "$(jq -n --arg e "$EMAIL" --arg p "$PASSWORD" '{email: $e, password: $p}')" \
    "$API/auth/user/emailpass" | jq -er .token
}
ADMIN_TOKEN="$(login)"
USER_ID="$(curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/users/me" | jq -er .user.id)"
PRODUCT="$(curl -fsS -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/products?limit=1&fields=id,title" | jq -er '.products[0].id')"
echo "check Admin user $USER_ID updates product $PRODUCT"

update_product_once() {
  curl -fsS -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
    -d "{\"metadata\": {\"k3_check\": \"$1\"}}" "$API/admin/products/$PRODUCT"
}
# The update sets a value, so it is safe to send again through a new
# port-forward when the pod of the first one went away.
update_product() {
  update_product_once "$1" && return 0
  echo "the port-forward broke; forwarding the API port again"
  forward_api
  update_product_once "$1"
}
# processed_lines <since> <component>: the product.updated lines in the logs
# of the component's pods since the time.
# With a label selector, kubectl logs prints only the last 10 lines of each pod
# unless --tail is given. The worker logs other lines after the event, so every
# read uses --tail=-1: the complete log since the time.
# It fails when the logs cannot be read, so a check never passes on missing
# logs.
processed_lines() {
  local logs
  # The read fails when the HPA removes one of the pods while kubectl reads
  # them ("pods ... not found"), so read the logs again.
  for _ in 1 2 3; do
    if logs="$(k logs -l "app.kubernetes.io/component=$2" --since-time="$1" --tail=-1 --prefix)"; then
      grep 'Processing product.updated' <<<"$logs" || true
      return 0
    fi
    sleep 2
  done
  return 1
}
# processed <since> <component>: count of those lines.
processed() {
  local lines
  lines="$(processed_lines "$1" "$2")" || return 1
  grep -c . <<<"$lines" || true
}
# record_processed <since> <file>: write the worker lines to the session record.
# The checks before it count the lines, so the record never stops the script.
record_processed() {
  { processed_lines "$1" worker || echo "cannot read the worker logs"; } | tee "$RECORD/$2"
}
# shellcheck disable=SC2329 # called through expect
wait_processed() {
  for _ in $(seq 1 30); do
    [ "$(processed "$1" worker)" -ge 1 ] && return 0
    sleep 2
  done
  return 1
}
SINCE="$(now)"
update_product "$STAMP-1"
expect "worker processed product.updated" wait_processed "$SINCE"
expect "API processed no event" test "$(processed "$SINCE" api)" = 0
record_processed "$SINCE" worker-consumption.txt

echo "== Restart"
# The EXIT trap restores this count when a step below fails.
WORKER_REPLICAS="$(k get deployment worker -o jsonpath='{.spec.replicas}')"
k scale deployment/worker --replicas=0
k wait --for=delete pod -l app.kubernetes.io/component=worker --timeout=2m || true
SINCE="$(now)"
update_product "$STAMP-2"
echo "updated the product while no worker runs"
k scale deployment/worker --replicas="$WORKER_REPLICAS"
k rollout status deployment/worker --timeout=5m
WORKER_REPLICAS=""
expect "the new worker processed the event emitted while it was stopped" wait_processed "$SINCE"
record_processed "$SINCE" worker-restart.txt

k rollout restart deployment/api
# A new pod on a node that has run for less than 300 s is ready only after
# that (#336), so a rollout that adds a node takes up to about 7 minutes.
k rollout status deployment/api --timeout=10m
forward_api
expect "API /health after the restart" curl -fsS -o /dev/null "$API/health"
expect "the Admin session token works after the API restart" \
  curl -fsS -o /dev/null -H "Authorization: Bearer $ADMIN_TOKEN" "$API/admin/users/me"
SINCE="$(now)"
update_product "$STAMP-3"
expect "worker processed an event from the restarted API" wait_processed "$SINCE"
k get pods -o wide | tee "$RECORD/pods-after-restart.txt"

removed="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e "$REMOVE_CHECK_USERS")"
USER_CREATED=""
expect "removed the check users ($removed)" test "$removed" -ge 1
# shellcheck disable=SC2329 # called through expect
login_fails() { ! login >/dev/null 2>&1; }
expect "the check user can no longer sign in" login_fails

echo "failures=$failures" | tee "$RECORD/summary.txt"
exit "$failures"
