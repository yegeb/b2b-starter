#!/usr/bin/env bash
# Apply the bootstrap root (G2): the project budget, the required APIs and the
# Terraform state bucket, in this order.
# On the first run the state bucket does not exist yet. The script then applies
# with local state and moves that state into the bucket.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/bootstrap" && pwd)"
BUCKET="b2b-starter-48a-tfstate"
OVERRIDE="$ROOT/local_backend_override.tf"

tf() { terraform -chdir="$ROOT" "$@"; }

if gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1; then
  tf init -input=false
  tf apply -input=false "$@"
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
