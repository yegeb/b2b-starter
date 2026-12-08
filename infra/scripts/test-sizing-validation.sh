#!/usr/bin/env bash
# Check the Terraform variable validations of the sizing profiles (#69,
# #238). It needs no cloud access. CI runs it through check-static.sh.
# terraform validate does not read variable files, so this test plans a copy
# of the variables of each root, without its resources, providers or backend:
# - the default and every profile file pass the validations;
# - six t2d-standard-4 nodes pass (#294), also as a fixed pool (#341);
# - a dedicated e2-standard-2 Redis VM passes (#309);
# - a node pool above 24 vCPU at its cap, an unknown node machine type and an
#   unknown PostgreSQL or Redis machine type are refused, and so is a node
#   pool minimum of zero or above the cap.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
B2B_SESSION_LOG_DIR="$(mktemp -d)" source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK" "$LOG_DIR"' EXIT
failures=0
pass() { echo "PASS $*"; }
fail() { echo "FAIL $*"; failures=$((failures + 1)); }

for root in session persistent; do
  mkdir -p "$WORK/$root"
  cp "$INFRA_DIR/terraform/$root/variables.tf" "$WORK/$root/"
  terraform -chdir="$WORK/$root" init -input=false >/dev/null
done

# plan_ok <root> <label> [terraform arguments]: the plan passes the validations.
plan_ok() {
  if terraform -chdir="$WORK/$1" plan -input=false -no-color "${@:3}" >"$WORK/out" 2>&1; then
    pass "$2"
  else
    fail "$2: $(grep -m1 -E 'Error|error' "$WORK/out")"
  fi
}
# plan_refused <root> <label> [terraform arguments]: a validation refuses it.
plan_refused() {
  if terraform -chdir="$WORK/$1" plan -input=false -no-color "${@:3}" >"$WORK/out" 2>&1; then
    fail "$2 was accepted"
  elif grep -q 'Invalid value for variable' "$WORK/out"; then
    pass "$2 is refused"
  else
    fail "$2 failed for another reason: $(grep -m1 -E 'Error|error' "$WORK/out")"
  fi
}

for root in session persistent; do
  plan_ok "$root" "$root default"
  for profile in "${SIZING_PROFILES[@]}"; do
    [ "$profile" = default ] && continue
    plan_ok "$root" "$root $profile" "-var-file=$INFRA_DIR/terraform/$root/sizing/$profile.tfvars"
  done
done

plan_refused session "seven e2-standard-4 nodes (28 vCPU)" -var node_machine_type=e2-standard-4 -var max_node_count=7
plan_ok session "six t2d-standard-4 nodes (24 vCPU)" -var node_machine_type=t2d-standard-4 -var max_node_count=6
plan_refused session "seven t2d-standard-4 nodes (28 vCPU)" -var node_machine_type=t2d-standard-4 -var max_node_count=7
plan_refused session "thirteen e2-standard-2 nodes (26 vCPU)" -var max_node_count=13
plan_refused session "an unknown node machine type" -var node_machine_type=e2-standard-8 -var max_node_count=1
plan_refused session "no node" -var max_node_count=0
plan_ok session "a fixed pool of six t2d-standard-4 nodes" -var node_machine_type=t2d-standard-4 -var max_node_count=6 -var min_node_count=6
plan_refused session "a node pool minimum above the cap" -var max_node_count=4 -var min_node_count=5
plan_refused session "a node pool minimum of zero" -var min_node_count=0
plan_ok persistent "a c2d-standard-4 PostgreSQL VM" -var postgres_machine_type=c2d-standard-4
plan_refused persistent "an unknown PostgreSQL machine type" -var postgres_machine_type=e2-standard-8
plan_ok persistent "a dedicated e2-standard-2 Redis VM" -var redis_machine_type=e2-standard-2
plan_refused persistent "an unknown Redis machine type" -var redis_machine_type=e2-standard-4

echo "sizing validation failures=$failures"
exit "$failures"
