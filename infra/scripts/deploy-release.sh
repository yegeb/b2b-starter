#!/usr/bin/env bash
# Release the backend to the cluster (K3). It needs a running session.
#
# 1. Check that the backend image exists in Artifact Registry, by digest.
# 2. Render the manifests in infra/kubernetes with the persistent Terraform
#    outputs and apply the namespace, service accounts, secret mounts,
#    network policies and configuration.
# 3. Run the migration Job of the image digest and wait for it. A failed or
#    late Job stops the release: the API and the worker keep their earlier
#    version.
# 4. Roll out the API, then the worker, and wait for each rollout.
#
# The image comes from BACKEND_IMAGE, or else from infra/kubernetes/release.env.
# It must name a digest: <registry>/backend@sha256:<digest>, with or without a
# tag before the @.
# A Job that already succeeded for the digest is not run again, unless
# B2B_RERUN_MIGRATION=1, which deletes it and runs it again on the existing
# data. Set B2B_SKIP_CREDENTIALS=1 to keep the current kubectl context.
# The manifest values are read through MANIFEST_VARS (lib.sh).
# shellcheck disable=SC2034
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

MANIFESTS="$INFRA_DIR/kubernetes"
NS=b2b
PUBLIC_ORIGIN="${B2B_PUBLIC_ORIGIN:-https://b2b-starter-48a.site}"
MIGRATION_TIMEOUT=900
ROLLOUT_TIMEOUT=10m

if [ -z "${BACKEND_IMAGE:-}" ] && [ -f "$MANIFESTS/release.env" ]; then
  BACKEND_IMAGE="$(sed -n 's/^BACKEND_IMAGE=//p' "$MANIFESTS/release.env")"
fi
if ! [[ "${BACKEND_IMAGE:-}" =~ ^[a-z0-9.-]+/[^@[:space:]]+@sha256:([0-9a-f]{64})$ ]]; then
  echo "BACKEND_IMAGE must name an image by digest (<repository>/backend@sha256:<64 hex digits>). Got: ${BACKEND_IMAGE:-<unset>}" >&2
  exit 2
fi
DIGEST="${BASH_REMATCH[1]}"
RELEASE_ID="${DIGEST:0:12}"
# gcloud names an image by tag or by digest, not by both.
REPOSITORY="${BACKEND_IMAGE%@*}"
[[ "${REPOSITORY##*/}" != *:* ]] || REPOSITORY="${REPOSITORY%:*}"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/release-$STAMP"
mkdir -p "$RECORD"
say "release $RELEASE_ID of $BACKEND_IMAGE; records in $RECORD"

say "checking that the image exists in Artifact Registry"
gcloud artifacts docker images describe "$REPOSITORY@sha256:$DIGEST" --project="$PROJECT" --format='value(image_summary.digest)' >/dev/null

# Values of the manifests, from the persistent root.
tf "$PERSISTENT_ROOT" init -input=false >/dev/null
OUTPUTS="$RECORD/persistent-outputs.json"
tf "$PERSISTENT_ROOT" output -json > "$OUTPUTS"
out() { jq -er "$1" "$OUTPUTS"; }
PROJECT_ID="$(out .project_id.value)"
POSTGRES_HOST="$(out .postgres_host.value)"
REDIS_HOST="$(out .redis_host.value)"
API_GSA="$(out '.kubernetes_service_accounts.value["b2b/api"]')"
WORKER_GSA="$(out '.kubernetes_service_accounts.value["b2b/worker"]')"
MIGRATION_GSA="$(out '.kubernetes_service_accounts.value["b2b/migration"]')"
for name in CLOUD_STORAGE_ORIGINALS_BUCKET CLOUD_STORAGE_CATALOG_BUCKET CLOUD_STORAGE_FILES_BUCKET \
  CLOUD_STORAGE_IMAGE_RESULTS_BUCKET CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET; do
  value="$(out ".bucket_env.value.$name")"
  printf -v "$name" '%s' "$value"
done
for name in PUBSUB_PROJECT_ID PUBSUB_TOPIC_NOTIFICATIONS PUBSUB_TOPIC_QUOTE_DOCUMENTS; do
  value="$(out ".pubsub_env.value.$name")"
  printf -v "$name" '%s' "$value"
done
export "${MANIFEST_VARS[@]}"

# render <manifest>: render it and keep a copy in the record. The manifests
# hold no secret value.
render() {
  render_manifest "$1" | tee "$RECORD/$1"
}

[ "${B2B_SKIP_CREDENTIALS:-}" = 1 ] || kube_credentials
kubectl config current-context > "$RECORD/context.txt"

say "applying the namespace, identities, secret mounts, network policies and configuration"
render namespace.yaml | kubectl apply -f -
for manifest in namespace-guards.yaml service-accounts.yaml secrets.yaml network-policies.yaml config.yaml; do
  render "$manifest" | kubectl apply -f -
done

JOB="migrate-$RELEASE_ID"
job_state() {
  kubectl -n "$NS" get job "$JOB" -o jsonpath='{range .status.conditions[?(@.status=="True")]}{.type}{" "}{end}' 2>/dev/null || true
}
if kubectl -n "$NS" get job "$JOB" >/dev/null 2>&1; then
  if [ "${B2B_RERUN_MIGRATION:-}" = 1 ]; then
    say "deleting the earlier Job $JOB to run it again on the existing data"
    kubectl -n "$NS" delete job "$JOB" --wait=true
  elif [[ " $(job_state) " == *" Complete "* ]]; then
    say "migration Job $JOB already succeeded for this digest"
  else
    say "ERROR: migration Job $JOB exists and has not succeeded: $(job_state). Read its logs, then delete it to run it again."
    exit 1
  fi
fi
if ! kubectl -n "$NS" get job "$JOB" >/dev/null 2>&1; then
  say "running migration Job $JOB"
  render migration-job.yaml | kubectl apply -f -
  deadline=$(( $(date +%s) + MIGRATION_TIMEOUT ))
  while :; do
    state="$(job_state)"
    [[ " $state " == *" Complete "* ]] && break
    if [[ " $state " == *" Failed "* ]] || [ "$(date +%s)" -gt "$deadline" ]; then
      kubectl -n "$NS" logs "job/$JOB" --tail=200 > "$RECORD/migration.log" 2>&1 || true
      kubectl -n "$NS" describe job "$JOB" > "$RECORD/migration-describe.txt" 2>&1 || true
      tail -40 "$RECORD/migration.log"
      say "ERROR: migration Job $JOB did not succeed (${state:-no condition}). The API and the worker are unchanged."
      exit 1
    fi
    sleep 5
  done
  kubectl -n "$NS" logs "job/$JOB" > "$RECORD/migration.log" 2>&1 || true
fi
kubectl -n "$NS" get job "$JOB" -o wide | tee "$RECORD/migration-job.txt"

for workload in api worker; do
  say "rolling out $workload"
  render "$workload.yaml" | kubectl apply -f -
  if ! kubectl -n "$NS" rollout status "deployment/$workload" --timeout="$ROLLOUT_TIMEOUT"; then
    kubectl -n "$NS" describe "deployment/$workload" > "$RECORD/$workload-describe.txt" 2>&1 || true
    kubectl -n "$NS" get pods -l "app.kubernetes.io/component=$workload" -o wide >> "$RECORD/$workload-describe.txt" 2>&1 || true
    say "ERROR: the $workload rollout did not finish. Read $RECORD/$workload-describe.txt. 'kubectl -n $NS rollout undo deployment/$workload' restores the previous version."
    exit 1
  fi
done

kubectl -n "$NS" get deployments,pods -o wide | tee "$RECORD/workloads.txt"
{
  echo "backend_image=$BACKEND_IMAGE"
  echo "release_id=$RELEASE_ID"
  echo "migration_job=$JOB"
  echo "finished=$(now)"
} | tee "$RECORD/summary.txt"
