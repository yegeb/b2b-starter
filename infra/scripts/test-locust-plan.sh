#!/usr/bin/env bash
# Check the Locust VM (P5) helpers of the session scripts. locust_deletions
# must find every plan that deletes a Locust resource, so session-recreate.sh
# never deletes the VM of an evaluation session, and must never take a failed
# or empty read for a plan that keeps the VM. locust_hours gives the hours
# that session-teardown.sh records for the tentative architecture's 40-hour planning estimate.
set -euo pipefail

SCRIPTS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
failures=0

# run <shell code>: run the code with lib.sh sourced. Print its output and
# its status.
run() {
  local out code
  set +e
  # The inner shell expands $1.
  # shellcheck disable=SC2016
  out="$(env -i PATH="/usr/bin:/bin:$(dirname "$(command -v jq)"):$(dirname "$(command -v python3)")" HOME="$WORK" \
    B2B_SESSION_LOG_DIR="$WORK/log" bash -c 'source "$1/lib.sh" && eval "$2"' _ "$SCRIPTS" "$1" 2>/dev/null)"
  code=$?
  set -e
  printf '%s|%s' "$code" "$out"
}

# expect <name> <expected status> <expected output> <actual status|output>
expect() {
  if [ "$4" = "$2|$3" ]; then
    echo "PASS $1: ${4//$'\n'/ }"
  else
    echo "FAIL $1: got '${4//$'\n'/ }', want '$2|${3//$'\n'/ }'"
    failures=$((failures + 1))
  fi
}

# deletions <name> <expected status> <expected output> <plan JSON>
deletions() {
  printf '%s' "$4" > "$WORK/plan.json"
  expect "$1" "$2" "$3" "$(run "locust_deletions < '$WORK/plan.json'")"
}

change() { printf '{"address":"%s","mode":"managed","name":"%s","change":{"actions":%s}}' "$1" "$2" "$3"; }
plan() { local IFS=,; printf '{"format_version":"1.2","resource_changes":[%s]}' "$*"; }

VM='google_compute_instance.locust[0]'
SA='google_service_account.locust[0]'
IAM='google_project_iam_member.locust_cluster_viewer[0]'

deletions "a plan that keeps the VM" 0 '' \
  "$(plan "$(change "$VM" locust '["no-op"]')" "$(change google_compute_router_nat.nat nat '["update"]')")"
deletions "a plan that creates the VM" 0 '' \
  "$(plan "$(change "$VM" locust '["create"]')" "$(change "$SA" locust '["create"]')")"
deletions "a plan without the VM in state" 0 '' '{"format_version":"1.2"}'
deletions "a plan that deletes the VM, its account and role" 0 "$SA
$VM
$IAM" \
  "$(plan "$(change "$SA" locust '["delete"]')" "$(change "$VM" locust '["delete"]')" "$(change "$IAM" locust_cluster_viewer '["delete"]')")"
deletions "a plan that replaces the VM" 0 "$VM" \
  "$(plan "$(change "$VM" locust '["delete","create"]')")"
deletions "a plan that deletes only a session resource" 0 '' \
  "$(plan "$(change google_container_cluster.main main '["delete"]')")"
deletions "an empty read" 1 '' ''
deletions "a terraform error" 1 '' 'Error: Failed to read the plan file'
deletions "JSON that is not a plan" 1 '' '{"resource_changes":[]}'

# The inner shell expands the command substitutions.
# shellcheck disable=SC2016
expect "hours of a 90-minute VM" 0 '1.50' "$(run 'locust_hours 2026-12-03T10:00:00.000-08:00 $(( $(date_s 2026-12-03T18:00:00+00:00) + 5400 ))')"
# shellcheck disable=SC2016
expect "hours of a VM in another time zone" 0 '2.00' "$(run 'locust_hours 2026-12-03T10:00:00+00:00 $(date_s 2026-12-03T04:00:00-08:00)')"

echo "failures=$failures"
exit "$failures"
