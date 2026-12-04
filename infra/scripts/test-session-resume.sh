#!/usr/bin/env bash
# Check that the session scripts continue after an interrupted teardown (G6).
# The functions of lib.sh run with stub gcloud and kubectl commands, which
# keep the state of the stub project in files.
#
# - gateway_cleanup: the Gateway network endpoint groups stay while the
#   Services keep the cloud.google.com/neg annotation, as on 3 December 2026.
#   The cleanup removes the annotations only after the load-balancer
#   resources are gone, and a second run after an interruption finishes it.
# - vm_ready_since_boot: a VM that still runs after an interrupted teardown
#   is ready, and a value from before the last start is not.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0
n=0

pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; failures=$((failures + 1)); }

# The stub project. Files in $STATE:
# - gateway: a Gateway exists.
# - lb: the number of list rounds in which the load-balancer resources remain
#   after the Gateway is deleted.
# - annotated: the Services carry the NEG annotation, so the NEGs remain.
# - stuck: the annotation cannot be removed.
# - log: the kubectl commands, with the remaining load-balancer rounds.
write_stubs() {
  mkdir -p "$1"
  cat > "$1/kubectl" <<'EOF'
#!/bin/bash
case "$*" in
  "api-resources "*) echo gateways.gateway.networking.k8s.io; echo httproutes.gateway.networking.k8s.io ;;
  "delete gateways"*) rm -f "$STATE/gateway"; echo "delete gateways" >> "$STATE/log" ;;
  "delete httproutes"*) echo "delete httproutes" >> "$STATE/log" ;;
  "annotate services --all --all-namespaces cloud.google.com/neg-")
    echo "annotate lb=$(cat "$STATE/lb")" >> "$STATE/log"
    [ -e "$STATE/stuck" ] && exit 1
    rm -f "$STATE/annotated" ;;
  *) echo "unexpected kubectl $*" >&2; exit 2 ;;
esac
EOF
  cat > "$1/gcloud" <<'EOF'
#!/bin/bash
case "$*" in
  "compute url-maps list "*)
    left=$(cat "$STATE/lb")
    if [ -e "$STATE/gateway" ] || [ "$left" -gt 0 ]; then echo gkegw1-url-map; fi
    [ -e "$STATE/gateway" ] || [ "$left" -eq 0 ] || echo $((left - 1)) > "$STATE/lb" ;;
  "compute network-endpoint-groups list "*)
    [ -e "$STATE/annotated" ] && printf 'k8s1-abc-b2b-api-9000-1\nk8s1-abc-b2b-storefront-8000-2\n' ;;
  "compute "*" list "*) ;;
  "compute instances get-guest-attributes "*) cat "$STATE/ready" ;;
  "compute instances describe "*) cat "$STATE/started" ;;
  *) echo "unexpected gcloud $*" >&2; exit 2 ;;
esac
exit 0
EOF
  chmod +x "$1/kubectl" "$1/gcloud"
}
BIN="$WORK/bin"
write_stubs "$BIN"

# run <function> [args]: run a function of lib.sh in a clean environment
# against the stub project of $STATE. Set the global status.
run() {
  set +e
  # The inner shell expands $1 and $@.
  # shellcheck disable=SC2016
  env -i PATH="$BIN:/usr/bin:/bin" HOME="$WORK" STATE="$STATE" B2B_SESSION_LOG_DIR="$WORK/log" \
    B2B_GATEWAY_WAIT_ATTEMPTS=5 B2B_GATEWAY_WAIT_INTERVAL=0 \
    bash -c 'source "$1/lib.sh" && "${@:2}"' _ "$SCRIPTS" "$@" > "$STATE/out" 2>&1
  status=$?
  set -e
}

new_state() {
  STATE="$WORK/state$((++n))"
  mkdir -p "$STATE"
  : > "$STATE/log"
}

# 1. The teardown of 3 December 2026: a Gateway, load-balancer resources that
# go after two list rounds, and NEGs that stay while the annotation stays.
new_state
touch "$STATE/gateway" "$STATE/annotated"
echo 2 > "$STATE/lb"
run gateway_cleanup
if [ "$status" = 0 ] && [ ! -e "$STATE/annotated" ]; then
  pass "the cleanup removes the Gateway and the NEGs"
else
  fail "the cleanup removes the Gateway and the NEGs (status $status)"; cat "$STATE/out"
fi
if ! grep -q '^annotate lb=[1-9]' "$STATE/log" && grep -q '^annotate lb=0' "$STATE/log"; then
  pass "the annotations are removed only after the load-balancer resources are gone"
else
  fail "the annotations are removed only after the load-balancer resources are gone"; cat "$STATE/log"
fi

# 2. A run after the interruption of 3 December 2026: no Gateway and no
# load-balancer resource, but the NEGs and their annotations remain.
new_state
touch "$STATE/annotated"
echo 0 > "$STATE/lb"
run gateway_cleanup
if [ "$status" = 0 ] && [ ! -e "$STATE/annotated" ]; then
  pass "a second run after an interruption deletes the remaining NEGs"
else
  fail "a second run after an interruption deletes the remaining NEGs (status $status)"; cat "$STATE/out"
fi

# 3. NEGs that never go stop the teardown before the destroy.
new_state
touch "$STATE/annotated" "$STATE/stuck"
echo 0 > "$STATE/lb"
run gateway_cleanup
if [ "$status" = 1 ] && grep -q 'ERROR: the network endpoint groups are not deleted' "$STATE/out"; then
  pass "remaining NEGs stop the cleanup with an error"
else
  fail "remaining NEGs stop the cleanup with an error (status $status)"; cat "$STATE/out"
fi

# 4. Load-balancer resources that never go stop the cleanup, and the NEG
# annotations stay.
new_state
touch "$STATE/annotated"
echo 99 > "$STATE/lb"
run gateway_cleanup
if [ "$status" = 1 ] && [ -e "$STATE/annotated" ] && ! grep -q '^annotate' "$STATE/log"; then
  pass "remaining load-balancer resources stop the cleanup before the annotations change"
else
  fail "remaining load-balancer resources stop the cleanup before the annotations change (status $status)"; cat "$STATE/log"
fi

# vm_ready_since_boot cases: <name> <expected status> <ready value> <last start>
ready_case() {
  new_state
  printf '%s\n' "$3" > "$STATE/ready"
  printf '%s\n' "$4" > "$STATE/started"
  run vm_ready_since_boot b2b-postgres
  if [ "$status" = "$2" ]; then pass "$1"; else fail "$1 (status $status, want $2)"; cat "$STATE/out"; fi
}
started=2026-12-02T21:56:11.253-08:00
started_s=$(python3 -c 'import datetime, sys; print(int(datetime.datetime.fromisoformat(sys.argv[1]).timestamp()))' "$started")
ready_case "a VM that still runs after an interrupted teardown is ready" 0 $((started_s + 81)) "$started"
ready_case "a ready time from before the last start is stale" 1 $((started_s - 3600)) "$started"
ready_case "a startup script that still runs is not ready" 1 0 "$started"
ready_case "a missing ready attribute is not ready" 1 "" "$started"
ready_case "a missing start time is not ready" 1 $((started_s + 81)) ""

echo "failures=$failures"
exit "$failures"
