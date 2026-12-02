#!/usr/bin/env bash
# Apply the bootstrap root (G2): the project budget, the required APIs and the
# Terraform state bucket, in this order. Then remove the auto-mode default
# network that a new project gets, with its firewall rules that allow SSH and
# RDP from 0.0.0.0/0 (review finding B3). No resource of this project uses it.
# On the first run the state bucket does not exist yet. The script then applies
# with local state and moves that state into the bucket.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/bootstrap" && pwd)"
BUCKET="b2b-starter-48a-tfstate"
OVERRIDE="$ROOT/local_backend_override.tf"

tf() { terraform -chdir="$ROOT" "$@"; }

remove_default_network() {
  local project rules
  project="$(gcloud config get-value project 2>/dev/null)"
  if ! gcloud compute networks describe default --project="$project" >/dev/null 2>&1; then
    echo "The default network does not exist."
    return
  fi
  rules="$(gcloud compute firewall-rules list --project="$project" --filter='network~/networks/default$' --format='value(name)')"
  if [ -n "$rules" ]; then
    # Word splitting is intended: one argument per rule name.
    # shellcheck disable=SC2086
    gcloud compute firewall-rules delete $rules --project="$project" --quiet
  fi
  gcloud compute networks delete default --project="$project" --quiet
  echo "Removed the default network and its firewall rules."
}

if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  tf init -input=false
  tf apply -input=false "$@"
  remove_default_network
  exit 0
fi

echo "State bucket gs://$BUCKET does not exist: first run with local state."
trap 'rm -f "$OVERRIDE"' EXIT
cat > "$OVERRIDE" <<'TF'
terraform {
  backend "local" {}
}
TF
tf init -input=false -reconfigure
tf apply -input=false "$@"
rm -f "$OVERRIDE"
tf init -input=false -migrate-state -force-copy
rm -f "$ROOT/terraform.tfstate" "$ROOT/terraform.tfstate.backup"
echo "Bootstrap state moved to gs://$BUCKET/bootstrap."
remove_default_network
