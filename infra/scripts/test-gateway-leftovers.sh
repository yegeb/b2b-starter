#!/usr/bin/env bash
# Check that the Gateway load-balancer inventory of session-teardown.sh never
# takes a failed list request for an empty inventory (G6, Codex review of
# #181). gateway_leftovers from lib.sh runs with a stub gcloud command.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

# check <name> <expected status> <expected output> <stub body> [scope]
check() {
  local name="$1" want_code="$2" want_out="$3" scope="${5:-}" dir="$WORK/case$((++n))" out code
  mkdir -p "$dir/bin"
  printf '#!/bin/sh\n%s\n' "$4" > "$dir/bin/gcloud"
  chmod +x "$dir/bin/gcloud"
  set +e
  # The inner shell expands $1.
  # shellcheck disable=SC2016
  out="$(env -i PATH="$dir/bin:/usr/bin:/bin" HOME="$WORK" B2B_SESSION_LOG_DIR="$WORK/log" \
    bash -c 'source "$1/lib.sh" && gateway_leftovers ${2:+"$2"}' _ "$SCRIPTS" "$scope" 2>/dev/null)"
  code=$?
  set -e
  if [ "$code" = "$want_code" ] && [ "$out" = "$want_out" ]; then
    echo "PASS $name: status $code, output '${out}'"
  else
    echo "FAIL $name: status $code (want $want_code), output '${out}' (want '${want_out}')"
    failures=$((failures + 1))
  fi
}

n=0
check "no leftovers" 0 0 'exit 0'
check "two leftovers" 0 2 'case "$*" in
  "compute url-maps list "*) echo gkegw1-url-map ;;
  "compute network-endpoint-groups list "*) echo k8s1-abc-b2b-api-9000 ;;
esac'
check "a failed list request" 1 "" 'case "$*" in
  "compute backend-services list "*) echo "UNAVAILABLE" >&2; exit 1 ;;
esac'
check "every list request fails" 1 "" 'exit 1'
two='case "$*" in
  "compute url-maps list "*) echo gkegw1-url-map ;;
  "compute network-endpoint-groups list "*) echo k8s1-abc-b2b-api-9000 ;;
esac'
check "load-balancer resources only" 0 1 "$two" lb
check "network endpoint groups only" 0 1 "$two" negs
check "an unknown scope" 1 "" 'exit 0' all-of-it

echo "failures=$failures"
exit "$failures"
