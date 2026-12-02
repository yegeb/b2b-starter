#!/usr/bin/env bash
# Apply the bootstrap root (G2): the project budget, the required APIs and the
# Terraform state bucket, in this order. Then remove the auto-mode default
# network that a new project gets, with its firewall rules that allow SSH and
# RDP from 0.0.0.0/0 (review finding B3). No resource of this project uses it.
# On the first run the state bucket does not exist yet. The script then applies
# with local state and moves that state into the bucket.
#
# The script works only on project b2b-starter-48a (review finding R1). It
# stops when B2B_PROJECT_ID or the active gcloud project names another
# project, and every gcloud command names the project explicitly. It asks for
# the project ID before it deletes the default network. To confirm without a
# terminal, set B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL to the project ID.
set -euo pipefail

EXPECTED_PROJECT="b2b-starter-48a"
PROJECT="${B2B_PROJECT_ID:-$EXPECTED_PROJECT}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../terraform/bootstrap" && pwd)"
BUCKET="b2b-starter-48a-tfstate"
OVERRIDE="$ROOT/local_backend_override.tf"

if [ "$PROJECT" != "$EXPECTED_PROJECT" ]; then
  echo "B2B_PROJECT_ID is $PROJECT, but this script works only on $EXPECTED_PROJECT. Stopping." >&2
  exit 1
fi
CONFIGURED="$(gcloud config get-value project 2>/dev/null || true)"
if [ "$CONFIGURED" != "$EXPECTED_PROJECT" ]; then
  echo "The active gcloud project is '${CONFIGURED:-unset}', not $EXPECTED_PROJECT." >&2
  echo "Run: gcloud config set project $EXPECTED_PROJECT. Stopping." >&2
  exit 1
fi

tf() { terraform -chdir="$ROOT" "$@"; }
# Terraform reads the project from this variable. Unlike -var, it also works
# with a saved plan file as the argument.
export TF_VAR_project_id="$PROJECT"
apply() { tf apply -input=false "$@"; }

remove_default_network() {
  local rules answer
  if ! gcloud compute networks describe default --project="$PROJECT" >/dev/null 2>&1; then
    echo "The default network of $PROJECT does not exist."
    return
  fi
  rules="$(gcloud compute firewall-rules list --project="$PROJECT" --filter='network~/networks/default$' --format='value(name)')"
  echo "Project $PROJECT has the default network with these firewall rules: $(echo "${rules:-none}" | tr '\n' ' ')"
  answer="${B2B_CONFIRM_DEFAULT_NETWORK_REMOVAL:-}"
  if [ -z "$answer" ] && [ -t 0 ]; then
    read -r -p "Type the project ID to delete them: " answer
  fi
  if [ "$answer" != "$PROJECT" ]; then
    echo "Not confirmed: kept the default network. Remove it by hand (infra/README.md)." >&2
    return
  fi
  if [ -n "$rules" ]; then
    # Word splitting is intended: one argument per rule name.
    # shellcheck disable=SC2086
    gcloud compute firewall-rules delete $rules --project="$PROJECT" --quiet
  fi
  gcloud compute networks delete default --project="$PROJECT" --quiet
  echo "Removed the default network of $PROJECT and its firewall rules."
}

if gcloud storage buckets describe "gs://$BUCKET" --project="$PROJECT" >/dev/null 2>&1; then
  tf init -input=false
  apply "$@"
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
apply "$@"
rm -f "$OVERRIDE"
tf init -input=false -migrate-state -force-copy
rm -f "$ROOT/terraform.tfstate" "$ROOT/terraform.tfstate.backup"
echo "Bootstrap state moved to gs://$BUCKET/bootstrap."
remove_default_network
