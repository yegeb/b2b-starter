#!/usr/bin/env bash
# Shared settings and helpers of the session scripts (G6). Source it.
# The scripts that source this file use the variables below.
# shellcheck disable=SC2034

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PERSISTENT_ROOT="$INFRA_DIR/terraform/persistent"
SESSION_ROOT="$INFRA_DIR/terraform/session"
EDGE_ROOT="$INFRA_DIR/terraform/edge"
PROJECT="${B2B_PROJECT_ID:-b2b-starter-48a}"
ZONE="${B2B_ZONE:-us-central1-a}"
DATA_VMS=(b2b-postgres b2b-redis)
DATA_DISKS=(b2b-postgres-data b2b-redis-data)
CLUSTER=b2b-gke
NODE_POOL=b2b-pool

# Session records for the P4 ledger: inventories and start and stop times.
LOG_DIR="${B2B_SESSION_LOG_DIR:-$HOME/.local/state/b2b-starter-48a/sessions}"
mkdir -p "$LOG_DIR"

# Sizing profile (#69): default, or trial-max for a measurement session that
# uses the CPU quota of the trial project. B2B_SIZING selects it. Each root
# and the manifests keep the default in their own defaults; a profile other
# than default adds infra/terraform/<root>/sizing/<profile>.tfvars and
# replaces infra/kubernetes/sizing/default.env. See "Sizing profiles" in
# infra/README.md.
SIZING="${B2B_SIZING:-default}"
SIZING_PROFILES=(default trial-max)

# check_sizing: return 1 with a message when B2B_SIZING names no profile.
check_sizing() {
  local profile
  for profile in "${SIZING_PROFILES[@]}"; do
    [ "$SIZING" = "$profile" ] && return 0
  done
  echo "B2B_SIZING must be one of: ${SIZING_PROFILES[*]}. Got: $SIZING" >&2
  return 1
}

# sizing_var_file <root directory>: print the -var-file argument of the
# profile for the session or persistent root, or nothing for the default
# profile. Return 1 when the file of another profile is missing, so a
# profile never runs with the default node pool or database.
sizing_var_file() {
  local file="$1/sizing/$SIZING.tfvars"
  check_sizing || return 1
  [ "$SIZING" != default ] || return 0
  if [ ! -f "$file" ]; then
    echo "sizing_var_file: $file is missing" >&2
    return 1
  fi
  echo "-var-file=$file"
}

# load_sizing: export the manifest values of the profile (SIZING_VARS).
load_sizing() {
  local file="$INFRA_DIR/kubernetes/sizing/$SIZING.env" name value
  check_sizing || return 1
  for name in "${SIZING_VARS[@]}"; do
    value="$(sed -n "s/^$name=//p" "$file")"
    if [ -z "$value" ]; then
      echo "load_sizing: $name is missing in $file" >&2
      return 1
    fi
    export "$name=$value"
  done
}

# Manifest values that the sizing profile sets (infra/kubernetes/sizing).
SIZING_VARS=(STOREFRONT_MIN_REPLICAS STOREFRONT_MAX_REPLICAS STOREFRONT_CPU_TARGET STOREFRONT_CPU_REQUEST API_CPU_REQUEST API_MIN_REPLICAS API_MAX_REPLICAS API_CPU_TARGET API_SCALE_UP_PODS API_SCALE_DOWN_PODS API_SCALE_UP_SECONDS API_HEADROOM_PODS API_NODE_SPREAD DATABASE_POOL_MAX)

# Variables that deploy-release.sh renders in the manifests of
# infra/kubernetes. Every other ${...} in a manifest is shell code that must
# stay as it is. test-manifests.sh checks both.
MANIFEST_VARS=(BACKEND_IMAGE RELEASE_ID PUBLIC_ORIGIN PUBLIC_HOSTNAME PROJECT_ID POSTGRES_HOST REDIS_HOST
  API_GSA WORKER_GSA MIGRATION_GSA STOREFRONT_GSA
  CLOUD_STORAGE_ORIGINALS_BUCKET CLOUD_STORAGE_CATALOG_BUCKET CLOUD_STORAGE_FILES_BUCKET
  CLOUD_STORAGE_IMAGE_RESULTS_BUCKET CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET
  PUBSUB_PROJECT_ID PUBSUB_TOPIC_NOTIFICATIONS PUBSUB_TOPIC_QUOTE_DOCUMENTS
  STOREFRONT_IMAGE STOREFRONT_RELEASE_ID KUBE_API_ENDPOINT
  "${SIZING_VARS[@]}")

# render_manifest <file>: print a manifest of infra/kubernetes with the
# exported values of MANIFEST_VARS. Stop when a variable that the manifest
# uses is empty.
render_manifest() {
  local name list="" file="$INFRA_DIR/kubernetes/$1"
  for name in "${MANIFEST_VARS[@]}"; do
    if grep -qF "\${$name}" "$file" && [ -z "${!name:-}" ]; then
      echo "render_manifest: $name is empty" >&2
      return 1
    fi
    list="$list \${$name}"
  done
  envsubst "$list" < "$file"
}

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# Write kubectl credentials for the DNS-based control-plane endpoint. The
# cluster has no public IP endpoint (B2 in 07-foundation.md, G2).
# It prints nothing on success and the gcloud error on failure.
kube_credentials() {
  local out
  if ! out="$(gcloud container clusters get-credentials "$CLUSTER" --zone="$ZONE" --project="$PROJECT" --dns-endpoint 2>&1)"; then
    echo "$out" >&2
    echo "cannot write the kubectl credentials of $CLUSTER" >&2
    return 1
  fi
}
say() { echo "[$(now)] $*"; }

tf() { terraform -chdir="$1" "${@:2}"; }

# Write the billable inventory of the project to a file.
inventory() {
  local out="$1"
  {
    echo "# Inventory of $PROJECT at $(now)"
    echo "## Compute instances"
    gcloud compute instances list --project="$PROJECT" --format='table(name,zone.basename(),machineType.basename(),status)'
    echo "## Disks"
    gcloud compute disks list --project="$PROJECT" --format='table(name,zone.basename(),type.basename(),sizeGb,users.len():label=ATTACHED)'
    echo "## GKE clusters"
    gcloud container clusters list --project="$PROJECT" --format='table(name,location,status,currentNodeCount)'
    echo "## External and internal addresses"
    gcloud compute addresses list --project="$PROJECT" --format='table(name,region.basename(),addressType,status,address)'
    echo "## Forwarding rules"
    gcloud compute forwarding-rules list --project="$PROJECT" --format='table(name,region.basename(),IPAddress,loadBalancingScheme)'
    echo "## Target proxies, URL maps, backend services, health checks, network endpoint groups"
    gcloud compute target-https-proxies list --project="$PROJECT" --format='value(name)'
    gcloud compute target-http-proxies list --project="$PROJECT" --format='value(name)'
    gcloud compute url-maps list --project="$PROJECT" --format='value(name)'
    gcloud compute backend-services list --project="$PROJECT" --format='value(name)'
    gcloud compute health-checks list --project="$PROJECT" --format='value(name)'
    gcloud compute network-endpoint-groups list --project="$PROJECT" --format='value(name)'
    echo "## Cloud Routers"
    gcloud compute routers list --project="$PROJECT" --format='table(name,region.basename())'
    echo "## Buckets"
    gcloud storage buckets list --project="$PROJECT" --format='value(name)'
    echo "## Snapshots"
    gcloud compute snapshots list --project="$PROJECT" --format='table(name,diskSizeGb,storageBytes)'
  } > "$out" 2>&1
}

# Load-balancer resources that the GKE Gateway controller creates carry the
# gkegw prefix, and their network endpoint groups the k8s1 prefix.
# gateway_leftovers [lb|negs|all]: print how many of the load-balancer
# resources (lb), of the network endpoint groups (negs) or of both (all, the
# default) remain. Return 1 and print nothing when any list request fails, so
# a failed inventory is never taken for an empty one.
gateway_leftovers() {
  local kind names count=0 kinds=()
  case "${1:-all}" in
    lb) kinds=(forwarding-rules target-https-proxies target-http-proxies url-maps backend-services health-checks) ;;
    negs) kinds=(network-endpoint-groups) ;;
    all) kinds=(forwarding-rules target-https-proxies target-http-proxies url-maps backend-services health-checks
      network-endpoint-groups) ;;
    *) echo "gateway_leftovers: unknown scope $1" >&2; return 1 ;;
  esac
  for kind in "${kinds[@]}"; do
    local filter='name~^gkegw'
    # Gateway network endpoint groups are named k8s1-<hash>-<namespace>-<service>-...
    [ "$kind" = network-endpoint-groups ] && filter='name~^k8s1-'
    if ! names="$(gcloud compute "$kind" list --project="$PROJECT" --filter="$filter" --format='value(name)' 2>/dev/null)"; then
      echo "cannot list $kind" >&2
      return 1
    fi
    count=$((count + $(printf '%s' "$names" | grep -c . || true)))
  done
  echo "$count"
}

# Attempts and seconds between them of each wait of gateway_cleanup: 15
# minutes by default.
GATEWAY_WAIT_ATTEMPTS="${B2B_GATEWAY_WAIT_ATTEMPTS:-60}"
GATEWAY_WAIT_INTERVAL="${B2B_GATEWAY_WAIT_INTERVAL:-15}"

# wait_gateway_leftovers <scope> <label> [command]: run the command, if any,
# then count the leftovers of the scope (gateway_leftovers), until none remain.
# A failed list request counts as "not clean" and is retried. Return 1 when
# leftovers remain or the list still fails after the last attempt.
wait_gateway_leftovers() {
  local scope="$1" label="$2" left=unknown
  for _ in $(seq 1 "$GATEWAY_WAIT_ATTEMPTS"); do
    [ -z "${3:-}" ] || "$3"
    if left=$(gateway_leftovers "$scope"); then
      [ "$left" -eq 0 ] && return 0
      say "$left $label remain"
    else
      left=unknown
      say "cannot list the $label; retrying"
    fi
    sleep "$GATEWAY_WAIT_INTERVAL"
  done
  say "ERROR: the $label are not deleted after $GATEWAY_WAIT_ATTEMPTS attempts ($left remain). Inspect them before you destroy the cluster."
  return 1
}

# The Gateway controller adds the annotation cloud.google.com/neg to each
# Service that a route names, and does not remove it when the Gateway is
# deleted. The network endpoint groups stay as long as the annotation does.
# Without the annotation, the NEG controller deletes them.
remove_neg_annotations() {
  kubectl annotate services --all --all-namespaces cloud.google.com/neg- >/dev/null ||
    say "cannot remove the cloud.google.com/neg annotations; retrying"
}

# gateway_cleanup: delete every Gateway and HTTPRoute of the cluster in the
# current kubectl context, wait until the Gateway controller deletes its
# load-balancer resources, then remove the NEG annotations and wait until the
# network endpoint groups are deleted. The annotations stay until the
# load-balancer resources are gone, because a backend service that uses a
# network endpoint group keeps it. Each step can run again after an
# interruption. Return 1 when a wait does not confirm the cleanup.
gateway_cleanup() {
  if kubectl api-resources --api-group=gateway.networking.k8s.io -o name 2>/dev/null | grep -q '^gateways'; then
    say "deleting Gateways and HTTPRoutes"
    kubectl delete httproutes.gateway.networking.k8s.io --all --all-namespaces --wait=true --timeout=5m || true
    kubectl delete gateways.gateway.networking.k8s.io --all --all-namespaces --wait=true --timeout=10m || true
  fi
  say "waiting for the Gateway controller cleanup"
  wait_gateway_leftovers lb "load-balancer resources" || return 1
  say "removing the network endpoint group annotations of the Services"
  wait_gateway_leftovers negs "network endpoint groups" remove_neg_annotations
}

# tls_outcome: read the output of `openssl s_client -brief` on stdin. Print
# the protocol version that the server negotiated, "refused" when the server
# sent the protocol_version alert, or "unknown" for any other output. A local
# openssl that cannot offer the version fails without that alert, so its
# output is "unknown" and not "refused".
tls_outcome() {
  local out version
  out="$(cat)"
  version="$(sed -n 's/^Protocol version: *//p' <<<"$out" | head -1)"
  if [ -n "$version" ]; then
    echo "$version"
  elif grep -q 'alert protocol version' <<<"$out"; then
    echo refused
  else
    echo unknown
  fi
}

# date_s <RFC 3339 time>: Unix seconds, with the same result on macOS and Linux.
date_s() { python3 -c 'import datetime, sys; print(int(datetime.datetime.fromisoformat(sys.argv[1]).timestamp()))' "$1"; }

# backup_age <disk>: print the age in seconds of the newest READY snapshot of
# the disk that the schedule b2b-data-snapshots made. A manual snapshot does
# not count, so a removed schedule shows as a stale backup. Return 1 and print nothing when the list request fails or the
# disk has no snapshot, so a failed list is never taken for a current backup.
# The disk name is compared here: a server-side regular expression with a "/"
# or a "$" is an invalid Compute Engine filter.
backup_age() {
  local list created
  list="$(gcloud compute snapshots list --project="$PROJECT" --filter="status=READY" \
    --sort-by=~creationTimestamp \
    --format='value(sourceDisk.basename(),sourceSnapshotSchedulePolicy.basename(),creationTimestamp)' 2>/dev/null)" || return 1
  created="$(awk -v disk="$1" '$1 == disk && $2 == "b2b-data-snapshots" { print $3; exit }' <<<"$list")"
  [ -n "$created" ] || return 1
  echo $(($(date +%s) - $(date_s "$created")))
}

# locust_deletions: read a Terraform plan in JSON (terraform show -json) on
# stdin. Print the address of each Locust generator resource (P5) that the
# plan deletes, one on each line. Return 1 and print nothing when the input
# is not a plan, so a failed show is never taken for a plan that keeps the VM.
locust_deletions() {
  jq -nr 'input | if (type == "object") and has("format_version") then
      [(.resource_changes // [])[]
        | select(.mode == "managed" and (.name | startswith("locust"))
            and (.change.actions | index("delete")))
        | .address][]
    else error("not a Terraform plan") end' 2>/dev/null || return 1
}

# locust_hours <creation time, RFC 3339> <end time, Unix seconds>: print the
# hours between the two with two decimals, for the tentative architecture's 40-hour P5 planning estimate.
locust_hours() {
  awk -v s="$(( $2 - $(date_s "$1") ))" 'BEGIN { printf "%.2f\n", s / 3600 }'
}

# backup_max_age_seconds: print the age in seconds up to which a data disk
# backup is current (G5): the snapshot interval of the persistent root (output
# backup_interval_hours) plus one hour for the snapshot to finish. Return 1 and
# print nothing when the output cannot be read or is not a positive whole
# number. The persistent root must be initialized.
backup_max_age_seconds() {
  local hours
  hours="$(tf "$PERSISTENT_ROOT" output -raw backup_interval_hours 2>/dev/null)" || return 1
  [[ "$hours" =~ ^[1-9][0-9]*$ ]] || return 1
  echo $(((hours + 1) * 3600))
}

vm_status() {
  gcloud compute instances describe "$1" --zone="$ZONE" --project="$PROJECT" --format='value(status)'
}

# Print the b2b/ready guest attribute that the startup script sets: 0 while it
# runs, then the Unix time when the service accepts connections.
vm_ready() {
  gcloud compute instances get-guest-attributes "$1" --zone="$ZONE" --project="$PROJECT" \
    --query-path=b2b/ready --format='value(value)' 2>/dev/null || true
}

# vm_ready_since_boot <vm>: succeed when the b2b/ready time of the VM is from
# its current boot, with one minute for clock differences. The attribute
# survives a stop and start, so a value from before the last start is stale.
# A VM that was already running, as after an interrupted teardown, is ready
# without a restart.
vm_ready_since_boot() {
  local value started
  value="$(vm_ready "$1")"
  [[ "$value" =~ ^[0-9]+$ ]] && [ "$value" -gt 0 ] || return 1
  started="$(gcloud compute instances describe "$1" --zone="$ZONE" --project="$PROJECT" \
    --format='value(lastStartTimestamp)' 2>/dev/null)" || return 1
  [ -n "$started" ] || return 1
  started="$(date_s "$started")" || return 1
  [ "$value" -ge $((started - 60)) ]
}
