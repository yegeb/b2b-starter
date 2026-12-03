#!/usr/bin/env bash
# G5 backup and restore check. It needs the running data VMs and Cloud NAT
# (a session) and changes no setting of either VM.
#
#   backup-restore-check.sh [on-demand|scheduled]
#
# 1. Write a synthetic company row to PostgreSQL and a synthetic waiting job
#    to Redis on the live VMs, over IAP SSH.
# 2. Get one snapshot of each data disk that is newer than the records:
#    on-demand (the default) takes one now; scheduled waits for the next
#    snapshot of the b2b-data-snapshots schedule.
#    In scheduled mode the first row stays in the live database, and in the
#    Admin company list, until that snapshot: up to about 4 hours. Do not
#    run that mode during a demonstration.
# 3. Write a second company row and job. A restore must not contain them:
#    they mark the data-loss window.
# 4. Restore both snapshots to disks of a temporary VM g5-restore-<time> in
#    another zone. Each run names its own VM and disks, so two runs never
#    delete each other's resources. The VM has no service account and no
#    external address. Its tag b2b-g5-restore matches no ingress rule, and
#    the persistent root denies its egress to every private address.
#    The VM boots the image of the data VMs (persistent output vm_image).
#    restore-vm-startup.sh starts both stores without a network listener.
#    The restored PostgreSQL disk holds the role password verifiers, but no
#    TLS key file. Compare the restored IDs and values with the live ones,
#    check every table and index with pg_amcheck, and check that the VM
#    cannot connect to a GKE node.
# 5. Delete the VM, its disks, the on-demand snapshots and the synthetic live
#    records, and confirm that no restore resource remains.
#
# Records go to $LOG_DIR/g5-restore-<stamp>. No record holds a secret.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MODE="${1:-on-demand}"
case "$MODE" in on-demand | scheduled) ;; *)
  echo "usage: $0 [on-demand|scheduled]" >&2
  exit 2
  ;;
esac
REGION="${ZONE%-*}"
RESTORE_ZONE="${B2B_RESTORE_ZONE:-us-central1-b}"
POLICY=b2b-data-snapshots
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
LOWER_STAMP="$(tr '[:upper:]' '[:lower:]' <<<"$STAMP")"
# Each run has its own queue, so the wait-list position of its job does not
# depend on another run.
QUEUE="g5-restore-check-$LOWER_STAMP"
RESTORE_VM="g5-restore-$LOWER_STAMP"
RESTORE_DISKS=("$RESTORE_VM-postgres" "$RESTORE_VM-redis")
RECORD="$LOG_DIR/g5-restore-$STAMP"
mkdir -p "$RECORD"
SUMMARY="$RECORD/summary.txt"
COMPANY_BEFORE="comp_g5_${STAMP}_before"
COMPANY_AFTER="comp_g5_${STAMP}_after"
JOB_BEFORE="g5-${STAMP}-before"
JOB_AFTER="g5-${STAMP}-after"
SNAPSHOTS_TAKEN=()

record() { echo "$1=$2" | tee -a "$SUMMARY"; }

# ssh_vm <vm> <args...>: run the script on standard input as root on a live
# data VM. The VM reads its own secrets; none passes through this script.
ssh_vm() {
  local vm="$1"
  shift
  gcloud compute ssh "$vm" --zone="$ZONE" --project="$PROJECT" --tunnel-through-iap --quiet \
    --command="sudo bash -s -- $*" 2>>"$RECORD/ssh-stderr.txt"
}

# Scripts that ssh_vm runs on a live VM. $1, $2 and $3 are their arguments.
# The IDs hold only letters, digits, "_" and "-".
PG_WRITE=$(cat <<'EOF'
set -euo pipefail
sudo -u postgres psql -d medusa -qtAX -v ON_ERROR_STOP=1 -v id="$1" 2>/dev/null <<'SQL'
insert into company (id, name, email, currency_code)
values (:'id', 'G5 restore check ' || :'id', 'g5-restore@example.invalid', 'usd')
returning id || '|' || name || '|' || email || '|' || created_at::text;
SQL
EOF
)
PG_DELETE=$(cat <<'EOF'
set -euo pipefail
sudo -u postgres psql -d medusa -qtAX -v ON_ERROR_STOP=1 -v a="$1" -v b="$2" 2>/dev/null <<'SQL'
delete from company where id in (:'a', :'b');
SQL
EOF
)
# A waiting job in the BullMQ key layout: a job hash and the wait list of a
# queue that no worker consumes. The password goes to redis-cli in its
# environment on the Redis VM only.
REDIS_WRITE=$(cat <<'EOF'
set -euo pipefail
REDISCLI_AUTH=$(sed -n 's/^requirepass //p' /etc/redis/b2b-secret.conf)
export REDISCLI_AUTH
rc() { redis-cli -e --tls --cacert /etc/redis/tls/ca.crt -h 127.0.0.1 -p 6379 "$@"; }
rc HSET "bull:$2:$1" name "$2" data "{\"company_id\":\"$3\"}" timestamp "$(date +%s%3N)" attemptsMade 0 >/dev/null
rc LPUSH "bull:$2:wait" "$1" >/dev/null
echo "$1|$(rc HGET "bull:$2:$1" name)|wait-position=$(rc LPOS "bull:$2:wait" "$1")"
EOF
)
REDIS_DELETE=$(cat <<'EOF'
set -euo pipefail
REDISCLI_AUTH=$(sed -n 's/^requirepass //p' /etc/redis/b2b-secret.conf)
export REDISCLI_AUTH
rc() { redis-cli -e --tls --cacert /etc/redis/tls/ca.crt -h 127.0.0.1 -p 6379 "$@"; }
rc DEL "bull:$3:$1" "bull:$3:$2" >/dev/null
rc LREM "bull:$3:wait" 0 "$1" >/dev/null
rc LREM "bull:$3:wait" 0 "$2" >/dev/null
EOF
)

# absent <kind> <name> [--zone=...]: succeed when the resource does not exist.
# A failed list request fails, so it is never taken for an empty inventory.
absent() {
  local out
  out="$(gcloud compute "$1" list --project="$PROJECT" --filter="name=$2" --format='value(name)' 2>/dev/null)" || return 1
  [ -z "$out" ]
}

cleanup() {
  local code=$? left="" name
  set +e
  # The startup script logs to the serial console. Keep it as evidence.
  gcloud compute instances get-serial-port-output "$RESTORE_VM" --zone="$RESTORE_ZONE" --project="$PROJECT" \
    2>/dev/null | grep -F 'google_metadata_script_runner' > "$RECORD/restore-serial.txt"
  say "cleanup: deleting the restore resources and the synthetic live records"
  # A delete of a resource that this run never made fails. The inventory
  # below decides whether anything remains.
  gcloud compute instances delete "$RESTORE_VM" --zone="$RESTORE_ZONE" --project="$PROJECT" --quiet >/dev/null 2>&1
  gcloud compute disks delete "${RESTORE_DISKS[@]}" --zone="$RESTORE_ZONE" --project="$PROJECT" --quiet >/dev/null 2>&1
  if [ "${#SNAPSHOTS_TAKEN[@]}" -gt 0 ]; then
    gcloud compute snapshots delete "${SNAPSHOTS_TAKEN[@]}" --project="$PROJECT" --quiet >/dev/null 2>&1
  fi
  ssh_vm b2b-postgres "$COMPANY_BEFORE" "$COMPANY_AFTER" <<<"$PG_DELETE" >/dev/null ||
    left="$left live-postgres-records"
  ssh_vm b2b-redis "$JOB_BEFORE" "$JOB_AFTER" "$QUEUE" <<<"$REDIS_DELETE" >/dev/null ||
    left="$left live-redis-records"
  absent instances "$RESTORE_VM" || left="$left $RESTORE_VM"
  for name in "${RESTORE_DISKS[@]}"; do
    absent disks "$name" || left="$left $name"
  done
  for name in ${SNAPSHOTS_TAKEN[@]+"${SNAPSHOTS_TAKEN[@]}"}; do
    absent snapshots "$name" || left="$left $name"
  done
  left="${left# }"
  record restore_resources_left "${left:-none}"
  [ -z "$left" ] || code=1
  exit "$code"
}

trap cleanup EXIT
say "G5 restore check ($MODE); records in $RECORD"
record mode "$MODE"

# The restore VM boots the image of the data VMs, so the restored cluster
# finds the same PostgreSQL major version. vm_image is <project>/<name>, and
# like Terraform the script reads the name as an image first and else as an
# image family.
VM_IMAGE="$(tf "$PERSISTENT_ROOT" output -raw vm_image)"
[[ "$VM_IMAGE" =~ ^([a-z0-9-]+)/([a-z0-9-]+)$ ]] ||
  { say "ERROR: the vm_image output '$VM_IMAGE' is not <project>/<image or family>"; exit 1; }
IMAGE_PROJECT="${BASH_REMATCH[1]}"
IMAGE_NAME="${BASH_REMATCH[2]}"
if gcloud compute images describe "$IMAGE_NAME" --project="$IMAGE_PROJECT" >/dev/null 2>&1; then
  IMAGE_FLAGS=(--image="$IMAGE_NAME" --image-project="$IMAGE_PROJECT")
elif gcloud compute images describe-from-family "$IMAGE_NAME" --project="$IMAGE_PROJECT" >/dev/null 2>&1; then
  IMAGE_FLAGS=(--image-family="$IMAGE_NAME" --image-project="$IMAGE_PROJECT")
else
  say "ERROR: $VM_IMAGE is neither an image nor an image family"
  exit 1
fi
record restore_image "${IMAGE_FLAGS[*]}"

say "writing the synthetic records before the snapshot"
# write_records <company> <job> <when>: write both records and keep the values
# that the live stores return. An empty value stops the check.
write_records() {
  local company job
  company="$(ssh_vm b2b-postgres "$1" <<<"$PG_WRITE")"
  job="$(ssh_vm b2b-redis "$2" "$QUEUE" "$1" <<<"$REDIS_WRITE")"
  [ "${company%%|*}" = "$1" ] && [[ "$job" =~ ^$2\|$QUEUE\|wait-position=[0-9]+$ ]] ||
    { say "ERROR: a synthetic record was not written"; exit 1; }
  record "live_company_$3" "$company"
  record "live_job_$3" "$job"
}
write_records "$COMPANY_BEFORE" "$JOB_BEFORE" before
# Redis writes its append-only file to the disk every second. Only a
# snapshot that starts after this point must hold the records.
sleep 3
written_at=$(date +%s)

# newest_snapshot <disk> <after>: the newest READY snapshot of the disk made
# by the schedule after the Unix time.
newest_snapshot() {
  gcloud compute snapshots list --project="$PROJECT" --filter="status=READY" --sort-by=~creationTimestamp \
    --format='value(name,creationTimestamp,sourceDisk.basename(),sourceSnapshotSchedulePolicy.basename())' 2>/dev/null |
    while read -r name created disk policy; do
      if [ "$disk" = "$1" ] && [ "$policy" = "$POLICY" ] && [ "$(date_s "$created")" -gt "$2" ]; then
        echo "$name"
        break
      fi
    done || true
}

# The snapshot names, in snap_postgres and snap_redis (bash 3.2 has no maps).
snap_postgres=""
snap_redis=""
if [ "$MODE" = on-demand ]; then
  say "taking one snapshot of each data disk"
  snap_started=$(date +%s)
  for role in postgres redis; do
    name="g5-check-$LOWER_STAMP-$role"
    printf -v "snap_$role" '%s' "$name"
    SNAPSHOTS_TAKEN+=("$name")
    gcloud compute snapshots create "$name" --project="$PROJECT" \
      --source-disk="b2b-$role-data" --source-disk-zone="$ZONE" --storage-location="$REGION" \
      --labels="project=b2b-starter,purpose=g5-restore-check" --async --quiet >/dev/null 2>>"$RECORD/gcloud-stderr.txt"
  done
  for name in "${SNAPSHOTS_TAKEN[@]}"; do
    status=""
    for _ in $(seq 1 120); do
      status="$(gcloud compute snapshots describe "$name" --project="$PROJECT" --format='value(status)' 2>/dev/null || true)"
      [ "$status" = READY ] || [ "$status" = FAILED ] && break
      sleep 5
    done
    [ "$status" = READY ] || { say "ERROR: snapshot $name is ${status:-missing} after 10 minutes"; exit 1; }
  done
  record snapshot_seconds "$(($(date +%s) - snap_started))"
else
  say "waiting for the next scheduled snapshot of both data disks"
  for _ in $(seq 1 600); do
    snap_postgres="$(newest_snapshot b2b-postgres-data "$written_at")"
    snap_redis="$(newest_snapshot b2b-redis-data "$written_at")"
    [ -n "$snap_postgres" ] && [ -n "$snap_redis" ] && break
    sleep 30
  done
  [ -n "$snap_postgres" ] && [ -n "$snap_redis" ] ||
    { say "ERROR: no scheduled snapshot after 5 hours"; exit 1; }
fi
for role in postgres redis; do
  name="snap_$role"
  # macOS bash 3.2 misreads a ")" in quotes inside "$(...)": keep this out of one.
  details=$(gcloud compute snapshots describe "${!name}" --project="$PROJECT" \
    --format='value(creationTimestamp,storageBytes,storageLocations.list())')
  record "snapshot_$role" "${!name} $details"
done

say "writing the synthetic records after the snapshot"
write_records "$COMPANY_AFTER" "$JOB_AFTER" after

# The kubelet port of one GKE node: the egress deny rule must block it.
node_ip=$(gcloud compute instances list --project="$PROJECT" --filter="name~^gke-$CLUSTER-" \
  --format='value(networkInterfaces[0].networkIP)' | head -1)
PROBE="${node_ip:+$node_ip:10250}"
record private_probe_target "${PROBE:-none}"

say "restoring both snapshots to $RESTORE_VM in $RESTORE_ZONE"
restore_started=$(date +%s)
gcloud compute instances create "$RESTORE_VM" --project="$PROJECT" --zone="$RESTORE_ZONE" \
  --machine-type=e2-small --tags=b2b-g5-restore --subnet="$(tf "$PERSISTENT_ROOT" output -raw subnetwork)" --no-address \
  --no-service-account --no-scopes "${IMAGE_FLAGS[@]}" \
  --boot-disk-size=10GB --boot-disk-type=pd-standard \
  --shielded-secure-boot --shielded-vtpm --shielded-integrity-monitoring \
  --create-disk="name=${RESTORE_DISKS[0]},source-snapshot=$snap_postgres,device-name=g5-postgres,type=pd-balanced,auto-delete=yes" \
  --create-disk="name=${RESTORE_DISKS[1]},source-snapshot=$snap_redis,device-name=g5-redis,type=pd-balanced,auto-delete=yes" \
  --metadata="enable-oslogin=TRUE,enable-guest-attributes=TRUE,block-project-ssh-keys=TRUE,g5-check=$COMPANY_BEFORE $COMPANY_AFTER $JOB_BEFORE $JOB_AFTER $QUEUE,g5-probe=$PROBE" \
  --metadata-from-file="startup-script=$(dirname "${BASH_SOURCE[0]}")/restore-vm-startup.sh" \
  --labels="project=b2b-starter,purpose=g5-restore-check" --quiet >/dev/null
record restore_vm_created_seconds "$(($(date +%s) - restore_started))"

g5_attr() {
  gcloud compute instances get-guest-attributes "$RESTORE_VM" --zone="$RESTORE_ZONE" --project="$PROJECT" \
    --query-path="g5/$1" --format='value(value)' 2>/dev/null || true
}
state=""
for _ in $(seq 1 120); do
  state="$(g5_attr state)"
  [ "$state" = finished ] || [ "$state" = failed ] && break
  sleep 5
done
restore_finished=$(date +%s)
record restore_state "${state:-timeout}"
record restore_seconds "$((restore_finished - restore_started))"
gcloud compute instances get-guest-attributes "$RESTORE_VM" --zone="$RESTORE_ZONE" --project="$PROJECT" \
  --query-path=g5/ --format='value(key,value)' > "$RECORD/restore-attributes.txt" 2>&1 || true
for key in t_boot t_mounted t_installed t_postgres t_redis t_done; do
  value="$(g5_attr "$key")"
  [ -n "$value" ] && record "restore_${key#t_}_after_seconds" "$((value - restore_started))"
done
for key in error pg_version pg_recovery pg_key_files pg_dumpall pg_amcheck pg_companies pg_quotes pg_orders redis_keys redis_aof_loaded tcp_listeners private_probe; do
  record "restored_$key" "$(g5_attr "$key")"
done

# Isolation of the restore VM, read back from Compute Engine.
ISOLATION_FILTER='"tags=\((.tags.items // []) | join(",")) service_accounts=\((.serviceAccounts // []) | length) external_addresses=\((.networkInterfaces[0].accessConfigs // []) | length)"'
isolation=$(gcloud compute instances describe "$RESTORE_VM" --zone="$RESTORE_ZONE" --project="$PROJECT" --format=json |
  jq -r "$ISOLATION_FILTER")
record restore_vm_isolation "$isolation"

DATA_PORT_PATTERN=':(5432|6379)$'
failures=0
check() {
  if [ "$2" = "$3" ]; then
    say "PASS $1"
  else
    say "FAIL $1: got '$2', want '$3'"
    failures=$((failures + 1))
  fi
}
live_before="$(grep '^live_company_before=' "$SUMMARY" | cut -d= -f2-)"
live_job="$(grep '^live_job_before=' "$SUMMARY" | cut -d= -f2-)"
check "restore VM finished" "$state" finished
check "company row written before the snapshot is restored with the same values" "$(g5_attr pg_before)" "$live_before"
check "company row written after the snapshot is absent" "$(g5_attr pg_after)" absent
check "waiting job written before the snapshot is restored in the wait list" "$(g5_attr redis_before)" "$live_job"
check "job written after the snapshot is absent" "$(g5_attr redis_after)" "$JOB_AFTER||wait-position="
check "PostgreSQL dumps every restored table" "$(g5_attr pg_dumpall)" ok
check "pg_amcheck finds no damaged table or B-tree index" "$(g5_attr pg_amcheck)" ok
check "the restored PostgreSQL disk holds no key file" "$(g5_attr pg_key_files)" 0
check "Redis loaded the append-only file" "$(g5_attr redis_aof_loaded)" 1
data_ports=$(tr ' ' '\n' <<<"$(g5_attr tcp_listeners)" | grep -cE "$DATA_PORT_PATTERN" || true)
check "no TCP listener on the PostgreSQL or Redis port" "$data_ports" 0
check "restore VM has only the restore tag, no service account and no external address" "$isolation" \
  "tags=b2b-g5-restore service_accounts=0 external_addresses=0"
if [ -n "$PROBE" ]; then
  check "a connection from the restore VM to a GKE node times out" "$(g5_attr private_probe)" timeout
fi
record failures "$failures"
[ "$failures" -eq 0 ]
