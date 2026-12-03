#!/usr/bin/env bash
# Start a cloud session (G6). Run it at the start of every session.
#
# 1. Record the start time for the P4 ledger.
# 2. Apply the session root: Cloud Router, Cloud NAT, the GKE cluster and its
#    node pool. Cloud NAT gives the data VMs their package egress.
# 3. Start both data VMs and wait until their startup scripts report ready.
# 4. Write the kubectl credentials of the cluster.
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
# K4 adds the storefront, the DNS update and the public smoke checks.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/recreate-$STAMP"
mkdir -p "$RECORD"
START=$(date +%s)
say "recreate started; records in $RECORD"
LOCUST=false
[ "${B2B_ENABLE_LOCUST:-}" = 1 ] && LOCUST=true

say "applying the session root"
tf "$SESSION_ROOT" init -input=false >/dev/null
tf "$SESSION_ROOT" plan -input=false -no-color -var enable_locust="$LOCUST" -out="$RECORD/session.tfplan" > "$RECORD/session-plan.txt"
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
# The startup script sets b2b/ready to the Unix time of its readiness. Accept
# only a value from this start, with one minute for clock differences.
VM_START=$(( $(date +%s) - 60 ))
ready_since_start() {
  local value
  value="$(vm_ready "$1")"
  [[ "$value" =~ ^[0-9]+$ ]] && [ "$value" -ge "$VM_START" ]
}
gcloud compute instances start "${DATA_VMS[@]}" --zone="$ZONE" --project="$PROJECT" --quiet
for vm in "${DATA_VMS[@]}"; do
  for _ in $(seq 1 60); do
    ready_since_start "$vm" && break
    sleep 10
  done
  if ! ready_since_start "$vm"; then
    say "ERROR: $vm did not report ready in 10 minutes. Read its serial console: gcloud compute instances get-serial-port-output $vm --zone=$ZONE"
    exit 1
  fi
  say "$vm ready"
done

kube_credentials
kubectl get nodes -o wide | tee "$RECORD/nodes.txt"

say "checking that a repeat plan of both roots shows no changes"
problems=0
for root in "$PERSISTENT_ROOT" "$SESSION_ROOT"; do
  tf "$root" init -input=false >/dev/null
  set +e
  vars=()
  [ "$root" = "$SESSION_ROOT" ] && vars=(-var enable_locust="$LOCUST")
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
  echo "repeat_plans_clean=$plans_clean"
  echo "release_deployed=$released"
} | tee "$RECORD/summary.txt"

exit "$problems"
