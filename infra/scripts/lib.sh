#!/usr/bin/env bash
# Shared settings and helpers of the session scripts (G6). Source it.
# The scripts that source this file use the variables below.
# shellcheck disable=SC2034

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PERSISTENT_ROOT="$INFRA_DIR/terraform/persistent"
SESSION_ROOT="$INFRA_DIR/terraform/session"
PROJECT="${B2B_PROJECT_ID:-b2b-starter-48a}"
ZONE="${B2B_ZONE:-us-central1-a}"
DATA_VMS=(b2b-postgres b2b-redis)
CLUSTER=b2b-gke

# Session records for the P4 ledger: inventories and start and stop times.
LOG_DIR="${B2B_SESSION_LOG_DIR:-$HOME/.local/state/b2b-starter-48a/sessions}"
mkdir -p "$LOG_DIR"

now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# Write kubectl credentials for the DNS-based control-plane endpoint. The
# cluster has no public IP endpoint (B2 in 07-foundation.md, G2).
kube_credentials() {
  gcloud container clusters get-credentials "$CLUSTER" --zone="$ZONE" --project="$PROJECT" --dns-endpoint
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
# gkegw prefix, and their network endpoint groups the k8s1 prefix. Count those
# that remain.
gateway_leftovers() {
  {
    gcloud compute forwarding-rules list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    gcloud compute target-https-proxies list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    gcloud compute target-http-proxies list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    gcloud compute url-maps list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    gcloud compute backend-services list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    gcloud compute health-checks list --project="$PROJECT" --filter='name~^gkegw' --format='value(name)'
    # Gateway network endpoint groups are named k8s1-<hash>-<namespace>-<service>-...
    gcloud compute network-endpoint-groups list --project="$PROJECT" --filter='name~^k8s1-' --format='value(name)'
  } 2>/dev/null | grep -c . || true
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
