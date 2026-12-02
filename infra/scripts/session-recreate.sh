#!/usr/bin/env bash
# Start a cloud session (G6). Run it at the start of every session.
#
# 1. Record the start time for the P4 ledger.
# 2. Apply the session root: Cloud Router, Cloud NAT, the GKE cluster and its
#    node pool. Cloud NAT gives the data VMs their package egress.
# 3. Start both data VMs and wait until their startup scripts report ready.
# 4. Write the kubectl credentials of the cluster.
# 5. Check that a repeat plan of both roots shows no changes.
#
# K3 and K4 add the release steps after step 4: deploy the recorded digests,
# update the DNS records of both hostnames and run the K4 smoke checks.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/recreate-$STAMP"
mkdir -p "$RECORD"
START=$(date +%s)
say "recreate started; records in $RECORD"

say "applying the session root"
tf "$SESSION_ROOT" init -input=false >/dev/null
tf "$SESSION_ROOT" plan -input=false -no-color -out="$RECORD/session.tfplan" > "$RECORD/session-plan.txt"
grep -E '^Plan:|^No changes' "$RECORD/session-plan.txt" || true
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

gcloud container clusters get-credentials "$CLUSTER" --zone="$ZONE" --project="$PROJECT"
kubectl get nodes -o wide | tee "$RECORD/nodes.txt"

say "checking that a repeat plan of both roots shows no changes"
problems=0
for root in "$PERSISTENT_ROOT" "$SESSION_ROOT"; do
  tf "$root" init -input=false >/dev/null
  set +e
  tf "$root" plan -input=false -no-color -detailed-exitcode > "$RECORD/replan-$(basename "$root").txt"
  code=$?
  set -e
  if [ "$code" -ne 0 ]; then
    say "ERROR: $(basename "$root") plan exit code $code; read $RECORD/replan-$(basename "$root").txt"
    problems=1
  else
    say "$(basename "$root"): no changes"
  fi
done

END=$(date +%s)
inventory "$RECORD/inventory.txt"
{
  echo "recreate_started=$(date -u -r "$START" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$START" +%Y-%m-%dT%H:%M:%SZ)"
  echo "recreate_finished=$(now)"
  echo "recreate_seconds=$((END - START))"
  echo "repeat_plans_clean=$([ "$problems" -eq 0 ] && echo yes || echo no)"
} | tee "$RECORD/summary.txt"

exit "$problems"
