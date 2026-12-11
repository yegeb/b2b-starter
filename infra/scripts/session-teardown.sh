#!/usr/bin/env bash
# End a cloud session (G6). Run it at the end of every session.
#
# 1. Record the inventory and the stop time for the P4 ledger.
# 2. Delete every Gateway and HTTPRoute and wait until the GKE Gateway
#    controller deletes the load-balancer resources that it created. Then
#    remove the network endpoint group annotations of the Services and wait
#    until the network endpoint groups are deleted (gateway_cleanup in lib.sh).
# 3. Destroy the session root: the GKE cluster, its node pool and disks,
#    Cloud NAT and the Cloud Router, and any other session resource.
# 4. Stop both data VMs. Their disks, the buckets and the other persistent
#    resources stay.
# 5. Check that only the persistent inventory remains.
#
# It records the hours of the Locust VM (P5), when the session had one, for
# the tentative architecture's 40-hour planning estimate.
#
# Before step 2 it checks that each data disk has a current snapshot (G5). A
# stale backup does not stop the teardown, because the session resources cost
# more than the risk, but the summary reports it and the script exits 1.
#
# Run it again after an interruption: each step continues from the state that
# the earlier run left.
#
# The script changes no resource of the persistent root.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/teardown-$STAMP"
mkdir -p "$RECORD"
START=$(date +%s)
say "teardown started; records in $RECORD"
inventory "$RECORD/inventory-before.txt"

backup_current=yes
# The maximum backup age follows the snapshot interval of the persistent root.
tf "$PERSISTENT_ROOT" init -input=false >/dev/null || say "ERROR: cannot initialize the persistent root"
if max_age=$(backup_max_age_seconds); then
  for disk in "${DATA_DISKS[@]}"; do
    if age=$(backup_age "$disk"); then
      say "the newest snapshot of $disk is $((age / 60)) minutes old"
      [ "$age" -le "$max_age" ] || { say "ERROR: the backup of $disk is older than $((max_age / 3600)) hours"; backup_current=no; }
    else
      say "ERROR: no snapshot of $disk, or the snapshot list failed"
      backup_current=no
    fi
  done
else
  say "ERROR: cannot read backup_interval_hours from the persistent root"
  backup_current=no
fi

# Read what must survive and what exists before anything is destroyed. Each
# lookup runs on its own, so a failed lookup stops the script and is never
# read as "no cluster" or as an empty list.
# The edge root keeps the global address of the Gateway between sessions (K4).
tf "$EDGE_ROOT" init -input=false >/dev/null
kept_address=$(tf "$EDGE_ROOT" output -raw gateway_address_name)
[ -n "$kept_address" ] || { say "ERROR: the edge root names no Gateway address"; exit 1; }
# The Locust VM (P5) of an evaluation session: its creation time, or nothing.
locust_created=$(gcloud compute instances list --project="$PROJECT" --filter="name=b2b-locust" --format='value(creationTimestamp)')
cluster_found=$(gcloud container clusters list --project="$PROJECT" --filter="name=$CLUSTER" --format='value(name)')

if [ -n "$cluster_found" ]; then
  kube_credentials
  gateway_cleanup || exit 1
fi

say "destroying the session root"
tf "$SESSION_ROOT" init -input=false >/dev/null
tf "$SESSION_ROOT" destroy -input=false -auto-approve -no-color | tee "$RECORD/session-destroy.txt" | tail -3

locust_deleted_at=$(date +%s)

say "stopping the data VMs"
gcloud compute instances stop "${DATA_VMS[@]}" --zone="$ZONE" --project="$PROJECT" --quiet

inventory "$RECORD/inventory-after.txt"
END=$(date +%s)

# Only the persistent inventory may remain.
problems=0
running=$(gcloud compute instances list --project="$PROJECT" --filter='status!=TERMINATED' --format='value(name)')
[ -n "$running" ] && { say "ERROR: instances still running: $running"; problems=1; }
clusters=$(gcloud container clusters list --project="$PROJECT" --format='value(name)')
[ -n "$clusters" ] && { say "ERROR: clusters remain: $clusters"; problems=1; }
routers=$(gcloud compute routers list --project="$PROJECT" --format='value(name)')
[ -n "$routers" ] && { say "ERROR: Cloud Routers remain: $routers"; problems=1; }
# Each list runs on its own, so a failed list stops the script and is never
# read as an empty list. The kept address of the edge root may remain.
addresses=$(gcloud compute addresses list --project="$PROJECT" --filter='addressType=EXTERNAL' --format='value(name)')
external=$(grep -v -x -F "$kept_address" <<<"$addresses" || true)
[ -n "$external" ] && { say "ERROR: external addresses remain: $external"; problems=1; }
rules=$(gcloud compute forwarding-rules list --project="$PROJECT" --format='value(name)')
[ -n "$rules" ] && { say "ERROR: forwarding rules remain: $rules"; problems=1; }
all_disks=$(gcloud compute disks list --project="$PROJECT" --format='value(name)')
disks=$(grep -v -x -E 'b2b-postgres|b2b-redis|b2b-postgres-data|b2b-redis-data' <<<"$all_disks" || true)
[ -n "$disks" ] && { say "ERROR: session disks remain: $disks"; problems=1; }

{
  echo "teardown_started=$(date -u -r "$START" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$START" +%Y-%m-%dT%H:%M:%SZ)"
  echo "teardown_finished=$(now)"
  echo "teardown_seconds=$((END - START))"
  echo "only_persistent_inventory_remains=$([ "$problems" -eq 0 ] && echo yes || echo no)"
  echo "data_disk_backup_current=$backup_current"
  if [ -n "$locust_created" ]; then
    echo "locust_created=$locust_created"
    echo "locust_deleted=$(date -u -r "$locust_deleted_at" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d "@$locust_deleted_at" +%Y-%m-%dT%H:%M:%SZ)"
    echo "locust_hours=$(locust_hours "$locust_created" "$locust_deleted_at")"
  fi
} | tee "$RECORD/summary.txt"
[ "$backup_current" = yes ] || problems=1

exit "$problems"
