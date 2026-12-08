#!/usr/bin/env bash
# Start a cloud session (G6). Run it at the start of every session.
#
# 1. Record the start time for the P4 ledger.
# 2. Apply the session root: Cloud Router, Cloud NAT, the GKE cluster and its
#    node pool. Cloud NAT gives the data VMs their package egress.
# 3. Start both data VMs and wait until their startup scripts report ready
#    from the current boot. A VM that still runs, as after an interrupted
#    teardown, keeps its readiness.
# 4. Write the kubectl credentials of the cluster, and add the nodes that the
#    node pool lacks below its minimum (#341).
# 5. Check that a repeat plan of both roots shows no changes.
# 6. Deploy the recorded backend release (infra/kubernetes/release.env) with
#    deploy-release.sh: the migration Job, then the API and the worker. Set
#    B2B_SKIP_RELEASE=1 to start the session without the workloads.
#
# The Locust VM (P5) exists only in evaluation sessions. Set
# B2B_ENABLE_LOCUST=1 to create it or to keep it. Without it, the script
# stops before the apply when the plan deletes the VM, so a repeated run in
# an evaluation session never deletes the VM and its unexported runs
# (infra/terraform/session/locust.md).
#
# B2B_SIZING selects the sizing profile (infra/README.md, "Sizing
# profiles"): the plans of both roots add its variable file, and the release
# uses its manifest values. Apply the persistent file of a profile before
# this script; the repeat plan of step 5 reports a persistent root that does
# not match the profile.
#
# B2B_FIXED_NODE_POOL=0 or 1 overrides the fixed_node_pool value of the
# profile in both plans (#341). The trial-max measurement layout keeps its
# six nodes; after the measurements, return to the resting layout, where the
# autoscaler removes the unused nodes:
#   B2B_SIZING=trial-max B2B_FIXED_NODE_POOL=0 B2B_ENABLE_LOCUST=1 B2B_SKIP_RELEASE=1 infra/scripts/session-recreate.sh
#
# K4 adds the storefront, the DNS update and the public smoke checks.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

check_sizing || exit 2

POOL_VARS=()
case "${B2B_FIXED_NODE_POOL:-}" in
  "") ;;
  0) POOL_VARS=(-var fixed_node_pool=false) ;;
  1) POOL_VARS=(-var fixed_node_pool=true) ;;
  *)
    echo "B2B_FIXED_NODE_POOL must be 0 or 1. Got: $B2B_FIXED_NODE_POOL" >&2
    exit 2
    ;;
esac

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/recreate-$STAMP"
mkdir -p "$RECORD"
START=$(date +%s)
say "recreate started, sizing $SIZING${B2B_FIXED_NODE_POOL:+, fixed node pool $B2B_FIXED_NODE_POOL}; records in $RECORD"
LOCUST=false
[ "${B2B_ENABLE_LOCUST:-}" = 1 ] && LOCUST=true

say "applying the session root"
tf "$SESSION_ROOT" init -input=false >/dev/null
sizing="$(sizing_var_file "$SESSION_ROOT")"
tf "$SESSION_ROOT" plan -input=false -no-color -var enable_locust="$LOCUST" ${sizing:+"$sizing"} ${POOL_VARS[@]+"${POOL_VARS[@]}"} -out="$RECORD/session.tfplan" > "$RECORD/session-plan.txt"
grep -E '^Plan:|^No changes' "$RECORD/session-plan.txt" || true
# A failed show or read stops the script: it is never taken for a plan that
# keeps the VM.
locust_deleted=$(tf "$SESSION_ROOT" show -json "$RECORD/session.tfplan" | locust_deletions) || {
  say "ERROR: cannot read the session plan"
  exit 1
}
if [ -n "$locust_deleted" ]; then
  say "ERROR: the plan deletes the Locust VM: ${locust_deleted//$'\n'/ }. Copy its runs off, then remove it as infra/terraform/session/locust.md describes, or set B2B_ENABLE_LOCUST=1 to keep it."
  exit 1
fi
tf "$SESSION_ROOT" apply -input=false -no-color "$RECORD/session.tfplan" | tee "$RECORD/session-apply.txt" | tail -3

say "starting the data VMs"
gcloud compute instances start "${DATA_VMS[@]}" --zone="$ZONE" --project="$PROJECT" --quiet
for vm in "${DATA_VMS[@]}"; do
  for _ in $(seq 1 60); do
    vm_ready_since_boot "$vm" && break
    sleep 10
  done
  if ! vm_ready_since_boot "$vm"; then
    say "ERROR: $vm did not report ready in 10 minutes. Read its serial console: gcloud compute instances get-serial-port-output $vm --zone=$ZONE"
    exit 1
  fi
  say "$vm ready"
done

kube_credentials

# A new pool starts with initial_node_count nodes, but GKE does not add nodes
# to a running pool when the apply raises its minimum: the cluster autoscaler
# waits until pods need them. A fixed pool (the trial-max measurement layout,
# #341) would then grow only under load, so the release and the next load
# test would start on fewer nodes than the profile plans. A lowered minimum
# needs nothing: the autoscaler removes the unused nodes.
pool_min="$(gcloud container node-pools describe "$NODE_POOL" --cluster="$CLUSTER" --zone="$ZONE" --project="$PROJECT" --format='value(autoscaling.minNodeCount)')"
pool_nodes="$(kubectl get nodes -l "cloud.google.com/gke-nodepool=$NODE_POOL" --no-headers | wc -l | tr -d ' ')"
if [ "${pool_min:-0}" -gt "$pool_nodes" ]; then
  say "the node pool has $pool_nodes nodes, below its minimum of $pool_min: resizing it"
  gcloud container clusters resize "$CLUSTER" --node-pool="$NODE_POOL" --num-nodes="$pool_min" --zone="$ZONE" --project="$PROJECT" --quiet
  for _ in $(seq 1 60); do
    ready="$(kubectl get nodes -l "cloud.google.com/gke-nodepool=$NODE_POOL" --no-headers | awk '$2 == "Ready"' | wc -l | tr -d ' ')"
    [ "$ready" -ge "$pool_min" ] && break
    sleep 10
  done
  if [ "$ready" -lt "$pool_min" ]; then
    say "ERROR: $ready of $pool_min nodes are ready after 10 minutes"
    exit 1
  fi
fi
kubectl get nodes -o wide | tee "$RECORD/nodes.txt"

say "checking that a repeat plan of both roots shows no changes"
problems=0
for root in "$PERSISTENT_ROOT" "$SESSION_ROOT"; do
  tf "$root" init -input=false >/dev/null
  vars=()
  [ "$root" = "$SESSION_ROOT" ] && vars=(-var enable_locust="$LOCUST")
  sizing="$(sizing_var_file "$root")"
  [ -z "$sizing" ] || vars+=("$sizing")
  [ "$root" = "$SESSION_ROOT" ] && vars+=(${POOL_VARS[@]+"${POOL_VARS[@]}"})
  set +e
  tf "$root" plan -input=false -no-color -detailed-exitcode ${vars[@]+"${vars[@]}"} > "$RECORD/replan-$(basename "$root").txt"
  code=$?
  set -e
  if [ "$code" -ne 0 ]; then
    say "ERROR: $(basename "$root") plan exit code $code; read $RECORD/replan-$(basename "$root").txt"
    problems=1
  else
    say "$(basename "$root"): no changes"
  fi
done

plans_clean=$([ "$problems" -eq 0 ] && echo yes || echo no)

if [ "${B2B_SKIP_RELEASE:-}" = 1 ]; then
  say "B2B_SKIP_RELEASE=1: no release deployed"
  released=skipped
elif B2B_SKIP_CREDENTIALS=1 "$(dirname "${BASH_SOURCE[0]}")/deploy-release.sh" 2>&1 | tee "$RECORD/release.txt"; then
  released=yes
else
  say "ERROR: the release failed; read $RECORD/release.txt"
  released=no
  problems=1
fi

END=$(date +%s)
inventory "$RECORD/inventory.txt"
{
  echo "recreate_started=$(date -u -r "$START" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$START" +%Y-%m-%dT%H:%M:%SZ)"
  echo "recreate_finished=$(now)"
  echo "recreate_seconds=$((END - START))"
  echo "sizing=$SIZING"
  echo "fixed_node_pool_override=${B2B_FIXED_NODE_POOL:-none}"
  echo "repeat_plans_clean=$plans_clean"
  echo "release_deployed=$released"
} | tee "$RECORD/summary.txt"

exit "$problems"
