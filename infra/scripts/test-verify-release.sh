#!/usr/bin/env bash
# Check that verify-release.sh reads the complete worker log (#241) and
# checks the kube-system disruption budgets (#69). The script runs against
# stub kubectl, curl and terraform commands of a healthy release.
#
# - With a label selector, kubectl logs prints only the last 10 lines of each
#   pod unless --tail is given. The stub does the same. The worker logs more
#   than 10 lines after "Processing product.updated", as in the release of
#   5 December 2026 that stopped after "API processed no event". The script
#   must pass and write the line to the session record.
# - A worker that logs no "Processing product.updated" still fails the
#   consumption checks.
# - A kube-system pod without a budget, or with two, fails the budget check.
#   DaemonSet and static pods need none.
# - An API pod that is not ready yet, as after a node scale-down, passes when
#   it becomes ready within the wait, and fails when it stays not ready.
#   A failed replica read is retried. A Deployment with a ready pod of an
#   older revision, or with no replicas, fails. READY_WAIT_SECONDS must be
#   a whole number.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; failures=$((failures + 1)); }

BIN="$WORK/bin"
mkdir -p "$BIN"
# The stub cluster. Files in $STATE:
# - silent: the worker logs no product.updated line.
# - removed: the check users are removed, so the sign-in fails.
# - unbudgeted: the kube-system budgets miss metrics-server and select
#   kube-dns twice.
# - settling: the API has 1 of 2 pods ready for the first 3 readings.
# - stuck: the API has 1 of 2 pods ready at every reading.
# - unreadable: the first API replica read fails.
# - surge: the API has 2 new pods, 1 of them ready, and a ready pod of the
#   older revision.
# - zero: the API has no replicas.
# The stub writes a line to readings at every API replica read.
cat > "$BIN/kubectl" <<'EOF'
#!/bin/bash
[ "$1 $2" = "-n b2b" ] && shift 2
# logs <prefix> <event>: 12 log lines of one pod, the event line first.
logs() {
  local lines=() i
  [ -z "$2" ] || lines+=("$1 Processing product.updated: {\"id\":\"prod_1\"}")
  for i in $(seq 1 $((12 - ${#lines[@]}))); do lines+=("$1 info line $i"); done
  case " $* $ARGS " in
    *" --tail=-1 "*) printf '%s\n' "${lines[@]}" ;;
    *) printf '%s\n' "${lines[@]}" | tail -n 10 ;;
  esac
}
# replicas <ready> <desired> <updated> <in all>: the replica line of a
# Deployment. kubectl prints nothing for an absent status field.
replicas() { echo "$1/$2 ready, $3 updated, $4 in all, generation 1/1"; }
ARGS="$*"
case "$ARGS" in
  "get deployment api -o jsonpath={.metadata.labels.b2b-starter/release}") echo r1 ;;
  "get deployment "*" -o jsonpath={.spec.template.spec.containers[0].image}") echo backend@sha256:1 ;;
  "get deployment "*" -o jsonpath={.spec.template.spec.serviceAccountName}") echo "$3" ;;
  "get deployment api -o jsonpath={.status.readyReplicas}/"*)
    echo x >> "$STATE/readings"
    n="$(($(wc -l < "$STATE/readings")))"
    if [ -e "$STATE/stuck" ] || { [ -e "$STATE/settling" ] && [ "$n" -le 3 ]; }; then replicas 1 2 2 2
    elif [ -e "$STATE/unreadable" ] && [ "$n" = 1 ]; then echo "Unable to connect to the server" >&2; exit 1
    elif [ -e "$STATE/surge" ]; then replicas 2 2 2 3
    elif [ -e "$STATE/zero" ]; then replicas "" 0 "" ""
    else replicas 2 2 2 2; fi ;;
  "get deployment "*" -o jsonpath={.status.readyReplicas}/"*) replicas 2 2 2 2 ;;
  "get deployment worker -o jsonpath={.spec.replicas}") echo 2 ;;
  "get job migrate-r1 -o jsonpath={.status.succeeded}") echo 1 ;;
  "get job migrate-r1 -o jsonpath="*) echo "2026-12-05T09:00:00Z 2026-12-05T09:01:00Z" ;;
  "get deployments,pods,services -o wide" | "get pods -o wide") echo "NAME READY" ;;
  "get services -o jsonpath="*) echo 'api={"app.kubernetes.io/component":"api"}' ;;
  "get namespaces -o jsonpath="*) printf 'b2b\nkube-system\n' ;;
  "-n kube-system get pods -o json")
    pod() { printf '{"metadata":{"name":"%s","labels":{"k8s-app":"%s"},"ownerReferences":[{"kind":"%s"}]}}' "$@"; }
    printf '{"items":[%s,%s,%s,%s]}\n' "$(pod kube-dns-a kube-dns ReplicaSet)" "$(pod metrics-server-a metrics-server ReplicaSet)" \
      "$(pod fluentbit-gke-a fluentbit-gke DaemonSet)" "$(pod kube-proxy-a kube-proxy Node)" ;;
  "-n kube-system get poddisruptionbudgets -o json")
    pdb() { printf '{"spec":{"selector":{"matchLabels":{"k8s-app":"%s"}}}}' "$1"; }
    if [ -e "$STATE/unbudgeted" ]; then
      printf '{"items":[%s,%s]}\n' "$(pdb kube-dns)" "$(pdb kube-dns)"
    else
      printf '{"items":[%s,%s]}\n' "$(pdb kube-dns)" "$(pdb metrics-server)"
    fi ;;
  "get networkpolicies -o json") echo '{"items":[{"spec":{"podSelector":{},"policyTypes":["Egress"]}}]}' ;;
  "apply -f -") cat > /dev/null ;;
  "wait "* | "scale "* | "rollout "* | "delete pod "*) ;;
  "port-forward "*) exec /bin/sleep 60 ;;
  "exec -i deployment/api -- "*) cat > /dev/null ;;
  "exec deployment/"*169.254.169.254*) echo "b2b-${2#deployment/}@stub.iam.gserviceaccount.com" ;;
  "exec deployment/api -- /opt/b2b/entrypoint.sh node -e "*provider_identity*) touch "$STATE/removed"; echo 1 ;;
  "exec deployment/"*"lookup(\"storage.googleapis.com\""*) ;;
  "exec "*"1.1.1.1"* | "exec k3-probe-"*) echo "timed out"; exit 1 ;;
  "exec deployment/"*"connect("*) echo open ;;
  "logs -l app.kubernetes.io/component=worker "*)
    event=1; [ -e "$STATE/silent" ] && event=""
    logs "[pod/worker-a/worker]" "$event"; logs "[pod/worker-b/worker]" "" ;;
  "logs -l app.kubernetes.io/component=api "*) logs "[pod/api-a/api]" "" ;;
  *) echo "unexpected kubectl $ARGS" >&2; exit 2 ;;
esac
EOF
cat > "$BIN/curl" <<'EOF'
#!/bin/bash
case "$*" in
  *"/health") ;;
  *"/auth/user/emailpass") [ -e "$STATE/removed" ] && exit 22; echo '{"token":"t"}' ;;
  *"/admin/users/me") echo '{"user":{"id":"user_1"}}' ;;
  *"/admin/products?limit=1"*) echo '{"products":[{"id":"prod_1"}]}' ;;
  *"/admin/products/prod_1") ;;
  *) echo "unexpected curl $*" >&2; exit 2 ;;
esac
EOF
cat > "$BIN/terraform" <<'EOF'
#!/bin/bash
case "$*" in
  *"output -raw postgres_host") echo 10.0.0.2 ;;
  *"output -raw redis_host") echo 10.0.0.3 ;;
  *) echo "unexpected terraform $*" >&2; exit 2 ;;
esac
EOF
# The script waits between log reads. The stub returns at once.
printf '#!/bin/sh\n' > "$BIN/sleep"
chmod +x "$BIN"/*

# run <name>: run verify-release.sh against the stub cluster of $WORK/<name>.
# Set the globals status, out and record.
run() {
  STATE="$WORK/$1"
  mkdir -p "$STATE/log"
  set -- "$STATE"
  set +e
  PATH="$BIN:$PATH" STATE="$1" B2B_SKIP_CREDENTIALS=1 B2B_SESSION_LOG_DIR="$1/log" \
    "$SCRIPTS/verify-release.sh" > "$STATE/out" 2>&1
  status=$?
  set -e
  out="$STATE/out"
  record="$(find "$STATE/log" -maxdepth 1 -name 'verify-release-*' | head -n 1)"
}
# readings <name>: the number of API replica reads in stub cluster <name>.
readings() { if [ -e "$WORK/$1/readings" ]; then wc -l < "$WORK/$1/readings" | tr -d ' '; else echo 0; fi; }
processing() { grep -q 'Processing product.updated' "$1" 2>/dev/null; }

run healthy
if [ "$status" = 0 ] && grep -qx 'failures=0' "$record/summary.txt" 2>/dev/null; then
  pass "a healthy release passes when the worker logs more than 10 lines after the event"
else
  fail "a healthy release passes when the worker logs more than 10 lines after the event (status $status)"
  tail -n 20 "$out"
fi
for file in worker-consumption.txt worker-restart.txt; do
  if processing "$record/$file"; then
    pass "the record $file has the worker line"
  else
    fail "the record $file has the worker line"
  fi
done

mkdir -p "$WORK/silent"
touch "$WORK/silent/silent"
run silent
if [ "$status" != 0 ] && grep -q '^FAIL worker processed product.updated$' "$out" &&
  grep -q '^FAIL the new worker processed the event emitted while it was stopped$' "$out" &&
  grep -q '^FAIL worker processed an event from the restarted API$' "$out" &&
  grep -qx 'failures=3' "$record/summary.txt" 2>/dev/null; then
  pass "a worker that logs no product.updated fails the three consumption checks"
else
  fail "a worker that logs no product.updated fails the three consumption checks (status $status)"
  tail -n 20 "$out"
fi

mkdir -p "$WORK/unbudgeted"
touch "$WORK/unbudgeted/unbudgeted"
run unbudgeted
check="every movable kube-system pod has one disruption budget (not: kube-dns-a (2 budgets) metrics-server-a (0 budgets) )"
if [ "$status" != 0 ] && grep -qxF "FAIL $check" "$out" && grep -qx 'failures=1' "$record/summary.txt" 2>/dev/null; then
  pass "a kube-system pod without one budget fails the budget check"
else
  fail "a kube-system pod without one budget fails the budget check (status $status)"
  grep 'kube-system pod' "$out" || tail -n 20 "$out"
fi

mkdir -p "$WORK/settling"
touch "$WORK/settling/settling"
run settling
if [ "$status" = 0 ] && grep -qxF 'PASS api has every replica ready on the current revision (2/2 ready, 2 updated, 2 in all, generation 1/1)' "$out" &&
  [ "$(readings settling)" = 4 ]; then
  pass "an API pod that becomes ready within the wait passes"
else
  fail "an API pod that becomes ready within the wait passes (status $status, $(readings settling) readings)"
  grep 'replica' "$out" || tail -n 20 "$out"
fi

mkdir -p "$WORK/stuck"
touch "$WORK/stuck/stuck"
run stuck
# 300 s at 5 s per reading: the first reading and 60 more.
if [ "$status" != 0 ] && grep -qxF 'FAIL api has every replica ready on the current revision (1/2 ready, 2 updated, 2 in all, generation 1/1; still not ready after 300 s)' "$out" &&
  grep -qx 'failures=1' "$record/summary.txt" 2>/dev/null && [ "$(readings stuck)" = 61 ]; then
  pass "an API pod that stays not ready fails after the wait"
else
  fail "an API pod that stays not ready fails after the wait (status $status, $(readings stuck) readings)"
  grep 'replica' "$out" || tail -n 20 "$out"
fi

mkdir -p "$WORK/unreadable"
touch "$WORK/unreadable/unreadable"
run unreadable
if [ "$status" = 0 ] && [ "$(readings unreadable)" = 2 ]; then
  pass "a failed replica read is retried"
else
  fail "a failed replica read is retried (status $status, $(readings unreadable) readings)"
  grep 'replica' "$out" || tail -n 20 "$out"
fi

for name in surge zero; do
  mkdir -p "$WORK/$name"
  touch "$WORK/$name/$name"
  READY_WAIT_SECONDS=10 run "$name"
  if [ "$status" != 0 ] && grep -q '^FAIL api has every replica ready on the current revision (.*; still not ready after 10 s)$' "$out" &&
    grep -qx 'failures=1' "$record/summary.txt" 2>/dev/null; then
    pass "an API Deployment in state $name fails the replica check"
  else
    fail "an API Deployment in state $name fails the replica check (status $status)"
    grep 'replica' "$out" || tail -n 20 "$out"
  fi
done

for wait in 5m -1; do
  READY_WAIT_SECONDS="$wait" run "wait$wait"
  if [ "$status" = 2 ] && grep -qxF "READY_WAIT_SECONDS must be a whole number of seconds, not '$wait'." "$out" &&
    [ "$(readings "wait$wait")" = 0 ]; then
    pass "READY_WAIT_SECONDS='$wait' stops the script before the checks"
  else
    fail "READY_WAIT_SECONDS='$wait' stops the script before the checks (status $status)"
    tail -n 20 "$out"
  fi
done

echo "failures=$failures"
[ "$failures" = 0 ]
