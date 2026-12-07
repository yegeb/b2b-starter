#!/usr/bin/env bash
# Release the application to the cluster (K3, K4). It needs a running session.
#
# 1. Check that the backend image exists in Artifact Registry, by digest.
# 2. Render the manifests in infra/kubernetes with the persistent Terraform
#    outputs and apply the namespace, service accounts, secret mounts,
#    network policies and configuration, and the disruption budgets of the
#    GKE system Deployments, so the cluster autoscaler can drain a node
#    (#211).
# 3. Run the migration Job of the image digest and wait for it. A failed or
#    late Job stops the release: the API and the worker keep their earlier
#    version.
# 4. Roll out the API, then the worker, and wait for each rollout.
# 5. Roll out the storefront when a storefront image is set, then apply its
#    autoscaler (storefront-autoscaling.yaml) when the sizing profile allows
#    more storefront pods than its minimum, or else its fixed count. This
#    also runs in a backend release, so a new profile reaches the storefront.
# 6. Apply the API autoscaler and the API headroom (api-headroom.yaml), or
#    a fixed API replica count without them, with
#    B2B_API_SCALING=fixed and B2B_API_REPLICAS (K5). With headroom pods,
#    also apply the Job that moves them back to the storefront nodes after
#    a peak (api-headroom-repack.yaml, #301), and remove it otherwise.
# 7. Apply the Gateway, its route and health checks, and wait until the
#    Gateway is programmed. Before the storefront exists, only the API paths
#    answer: the storefront build needs that public API (08-gke.md, step 3).
#    Set B2B_SKIP_GATEWAY=1 to keep the release private.
#
# B2B_SIZING selects the sizing profile: the CPU requests of the API and the
# storefront and the bounds and step of their autoscalers
# (infra/kubernetes/sizing/<profile>.env). The
# default is "default"; "trial-max" needs the node pool of the same profile
# (infra/README.md, "Sizing profiles").
#
# The images come from BACKEND_IMAGE and STOREFRONT_IMAGE, or else from
# infra/kubernetes/release.env. Each must name a digest:
# <registry>/<name>@sha256:<digest>, with or without a tag before the @. The
# storefront image is optional.
# A Job that already succeeded for the digest is not run again, unless
# B2B_RERUN_MIGRATION=1, which deletes it and runs it again on the existing
# data. Set B2B_SKIP_CREDENTIALS=1 to keep the current kubectl context.
# The manifest values are read through MANIFEST_VARS (lib.sh).
# shellcheck disable=SC2034
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

# API scaling (K5), checked first, so a refused release changes and records
# nothing: the HPA by default. B2B_API_SCALING=fixed removes the
# HPA and runs B2B_API_REPLICAS API pods, 1 to 4, for the comparison runs.
# B2B_API_REPLICAS has no default, and it is refused in HPA mode, so a run
# cannot get a replica count or a mode that the operator did not choose.
API_SCALING="${B2B_API_SCALING:-hpa}"
API_REPLICAS="${B2B_API_REPLICAS:-}"
case "$API_SCALING" in
  hpa)
    if [ -n "$API_REPLICAS" ]; then
      echo "B2B_API_REPLICAS needs B2B_API_SCALING=fixed. Unset it for the autoscaler." >&2
      exit 2
    fi
    ;;
  fixed)
    if ! [[ "$API_REPLICAS" =~ ^[1-4]$ ]]; then
      echo "B2B_API_REPLICAS must be 1 to 4, the K2 bounds. Got: ${API_REPLICAS:-<unset>}" >&2
      exit 2
    fi
    ;;
  *)
    echo "B2B_API_SCALING must be hpa or fixed. Got: $API_SCALING" >&2
    exit 2
    ;;
esac

# Sizing profile, also checked before any change.
load_sizing || exit 2

MANIFESTS="$INFRA_DIR/kubernetes"
NS=b2b
PUBLIC_ORIGIN="${B2B_PUBLIC_ORIGIN:-https://b2b-starter-48a.site}"
MIGRATION_TIMEOUT=900
ROLLOUT_TIMEOUT=10m

PUBLIC_HOSTNAME="${PUBLIC_ORIGIN#https://}"
for name in BACKEND_IMAGE STOREFRONT_IMAGE; do
  if [ -z "${!name:-}" ] && [ -f "$MANIFESTS/release.env" ]; then
    printf -v "$name" '%s' "$(sed -n "s/^$name=//p" "$MANIFESTS/release.env")"
  fi
done

# digest_ref <image>: print <repository>@sha256:<digest>, which gcloud accepts
# (it names an image by tag or by digest, not by both). Fail for an image
# without a digest.
digest_ref() {
  [[ "$1" =~ ^[a-z0-9.-]+/[^@[:space:]]+@sha256:([0-9a-f]{64})$ ]] || return 1
  local repository="${1%@*}"
  [[ "${repository##*/}" != *:* ]] || repository="${repository%:*}"
  echo "$repository@sha256:${BASH_REMATCH[1]}"
}
if ! BACKEND_REF="$(digest_ref "${BACKEND_IMAGE:-}")"; then
  echo "BACKEND_IMAGE must name an image by digest (<repository>/backend@sha256:<64 hex digits>). Got: ${BACKEND_IMAGE:-<unset>}" >&2
  exit 2
fi
RELEASE_ID="${BACKEND_REF##*sha256:}"
RELEASE_ID="${RELEASE_ID:0:12}"
STOREFRONT_REF=""
if [ -n "${STOREFRONT_IMAGE:-}" ]; then
  if ! STOREFRONT_REF="$(digest_ref "$STOREFRONT_IMAGE")"; then
    echo "STOREFRONT_IMAGE must name an image by digest. Got: $STOREFRONT_IMAGE" >&2
    exit 2
  fi
  STOREFRONT_RELEASE_ID="${STOREFRONT_REF##*sha256:}"
  STOREFRONT_RELEASE_ID="${STOREFRONT_RELEASE_ID:0:12}"
fi

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/release-$STAMP"
mkdir -p "$RECORD"
say "release $RELEASE_ID of $BACKEND_IMAGE, sizing $SIZING; records in $RECORD"

say "checking that the images exist in Artifact Registry"
for ref in "$BACKEND_REF" ${STOREFRONT_REF:+"$STOREFRONT_REF"}; do
  gcloud artifacts docker images describe "$ref" --project="$PROJECT" --format='value(image_summary.digest)' >/dev/null
done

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
STOREFRONT_GSA="$(out '.kubernetes_service_accounts.value["b2b/storefront"]')"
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

# The private IP endpoint of the control plane, the one address that the
# headroom re-pack Job may reach (api-headroom-repack.yaml).
KUBE_API_ENDPOINT="$(kubectl -n default get endpointslices -l kubernetes.io/service-name=kubernetes \
  -o jsonpath='{.items[*].endpoints[*].addresses[*]}')"
if ! [[ "$KUBE_API_ENDPOINT" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Service default/kubernetes must have one IPv4 endpoint. Got: ${KUBE_API_ENDPOINT:-<none>}" >&2
  exit 1
fi
export KUBE_API_ENDPOINT

say "applying the namespace, identities, secret mounts, network policies, configuration and the kube-system budgets"
render namespace.yaml | kubectl apply -f -
for manifest in namespace-guards.yaml service-accounts.yaml secrets.yaml network-policies.yaml config.yaml kube-system-pdbs.yaml; do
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

workloads=(api worker)
[ -z "$STOREFRONT_REF" ] || workloads+=(storefront)
for workload in "${workloads[@]}"; do
  say "rolling out $workload"
  render "$workload.yaml" | kubectl apply -f -
  if ! kubectl -n "$NS" rollout status "deployment/$workload" --timeout="$ROLLOUT_TIMEOUT"; then
    kubectl -n "$NS" describe "deployment/$workload" > "$RECORD/$workload-describe.txt" 2>&1 || true
    kubectl -n "$NS" get pods -l "app.kubernetes.io/component=$workload" -o wide >> "$RECORD/$workload-describe.txt" 2>&1 || true
    say "ERROR: the $workload rollout did not finish. Read $RECORD/$workload-describe.txt. 'kubectl -n $NS rollout undo deployment/$workload' restores the previous version."
    exit 1
  fi
done

# Storefront scaling (#294): its HPA when the profile allows more pods than
# its minimum, otherwise a fixed count. The Deployment has no replicas
# field, so a new Deployment starts with one pod and the HPA or the fixed
# count sets the rest.
if kubectl -n "$NS" get deployment storefront >/dev/null 2>&1; then
  if [ "$STOREFRONT_MAX_REPLICAS" -gt "$STOREFRONT_MIN_REPLICAS" ]; then
    say "applying the storefront autoscaler ($STOREFRONT_MIN_REPLICAS to $STOREFRONT_MAX_REPLICAS pods)"
    render storefront-autoscaling.yaml | kubectl apply -f -
    # The HPA raises a smaller count within a reading; this makes the
    # release wait for the minimum instead.
    replicas="$(kubectl -n "$NS" get deployment storefront -o jsonpath='{.spec.replicas}')"
    if [ "${replicas:-0}" -lt "$STOREFRONT_MIN_REPLICAS" ]; then
      kubectl -n "$NS" scale deployment/storefront --replicas="$STOREFRONT_MIN_REPLICAS"
    fi
  else
    say "fixed storefront scaling: $STOREFRONT_MIN_REPLICAS pods"
    kubectl -n "$NS" delete horizontalpodautoscaler storefront --ignore-not-found
    kubectl -n "$NS" scale deployment/storefront --replicas="$STOREFRONT_MIN_REPLICAS"
  fi
  kubectl -n "$NS" rollout status deployment/storefront --timeout="$ROLLOUT_TIMEOUT"
fi

# The headroom re-pack (#301): the script in its ConfigMap, then the Job and
# its access. The ConfigMap holds no secret value.
apply_headroom_repack() {
  kubectl -n "$NS" create configmap api-headroom-repack \
    --from-file=api-headroom-repack.mjs="$MANIFESTS/api-headroom-repack.mjs" --dry-run=client -o yaml |
    kubectl label --local -f - app.kubernetes.io/part-of=b2b-starter app.kubernetes.io/component=api-headroom-repack -o yaml |
    kubectl apply -f -
  render api-headroom-repack.yaml | kubectl apply -f -
}
remove_headroom_repack() {
  render api-headroom-repack.yaml | kubectl delete --ignore-not-found -f -
  kubectl -n "$NS" delete configmap api-headroom-repack --ignore-not-found
}

# API scaling (K5), checked above before any change.
if [ "$API_SCALING" = hpa ]; then
  say "applying the API autoscaler"
  render api-autoscaling.yaml | kubectl apply -f -
  say "applying the API headroom ($API_HEADROOM_PODS placeholder pods)"
  render api-headroom.yaml | kubectl apply -f -
  if [ "$API_HEADROOM_PODS" -gt 0 ]; then
    say "applying the headroom re-pack Job"
    apply_headroom_repack
  else
    remove_headroom_repack
  fi
else
  say "fixed API scaling: removing the autoscaler and running $API_REPLICAS API pods"
  kubectl -n "$NS" delete horizontalpodautoscaler api --ignore-not-found
  # A fixed API count needs no room for new pods.
  kubectl -n "$NS" delete deployment api-headroom --ignore-not-found
  remove_headroom_repack
  kubectl -n "$NS" scale deployment/api --replicas="$API_REPLICAS"
  kubectl -n "$NS" rollout status deployment/api --timeout="$ROLLOUT_TIMEOUT"
fi

if [ "${B2B_SKIP_GATEWAY:-}" != 1 ]; then
  say "applying the Gateway, the route and the health checks"
  render gateway.yaml | kubectl apply -f -
  if ! kubectl -n "$NS" wait --for=condition=Programmed gateway/b2b --timeout=20m; then
    kubectl -n "$NS" describe gateway b2b > "$RECORD/gateway-describe.txt" 2>&1 || true
    say "ERROR: the Gateway is not programmed. Read $RECORD/gateway-describe.txt."
    exit 1
  fi
  for condition in Accepted ResolvedRefs; do
    if ! kubectl -n "$NS" wait --for=jsonpath="{.status.parents[0].conditions[?(@.type==\"$condition\")].status}"=True httproute/b2b --timeout=5m; then
      kubectl -n "$NS" describe httproute b2b > "$RECORD/httproute-describe.txt" 2>&1 || true
      say "ERROR: the route is not $condition. Read $RECORD/httproute-describe.txt."
      exit 1
    fi
  done
  kubectl -n "$NS" get gateway,httproute,gcpgatewaypolicy,gcptrafficdistributionpolicy -o wide | tee "$RECORD/gateway.txt"
fi

kubectl -n "$NS" get deployments,pods -o wide | tee "$RECORD/workloads.txt"
{
  echo "storefront_image=${STOREFRONT_IMAGE:-}"
  echo "backend_image=$BACKEND_IMAGE"
  echo "release_id=$RELEASE_ID"
  echo "sizing=$SIZING"
  echo "migration_job=$JOB"
  echo "finished=$(now)"
} | tee "$RECORD/summary.txt"
