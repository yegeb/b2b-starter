#!/usr/bin/env bash
# Verify the least-privilege identities (G3). It needs a running session.
#
# Part 1 runs pods as the api, worker and migration Kubernetes service
# accounts. Workload Identity gives each pod its Google service account. Each
# pod tries one permitted and one denied operation on each sensitive boundary.
# Part 2 asks the IAM Policy Troubleshooter about the function, trigger and VM
# identities, which run outside the cluster, and about the revalidation secret
# of the storefront and the worker. Part 3 checks the project
# defaults: no service account with a primitive role, no default network and
# OS Login for every VM.
#
# Namespace b2b enforces Pod Security restricted and denies all traffic by
# default (K3). The probe pods therefore run as a non-root user with a
# restricted security context and carry the label b2b-starter/check=g3. A
# temporary NetworkPolicy lets only those pods reach DNS, HTTPS and the GKE
# metadata server. The script removes the pods and the policy at exit. Each
# pod has allow checks next to its deny checks, so a network failure shows as
# a failed allow check, not as a passed deny check.
#
# No credential or secret value is printed: secret reads go to /dev/null.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=b2b
IMAGE="${B2B_GCLOUD_IMAGE:-gcr.io/google.com/cloudsdktool/google-cloud-cli:stable}"
SA_DOMAIN="$PROJECT.iam.gserviceaccount.com"
B="$PROJECT"
PROBE="g3-probe/$(date -u +%Y%m%dT%H%M%SZ).txt"
failures=0

check() {
  # check <label> <expect: allow|deny> <exit code>
  local label="$1" expect="$2" code="$3" got
  got=$([ "$code" -eq 0 ] && echo allow || echo deny)
  if [ "$got" = "$expect" ]; then
    printf 'PASS %-6s %s\n' "$expect" "$label"
  else
    printf 'FAIL expected %s, got %s: %s\n' "$expect" "$got" "$label"
    failures=$((failures + 1))
  fi
}

kube_credentials
# Create the namespace and the Kubernetes service accounts only when the K3
# manifests have not created them, and remove only what this script created.
created_ns=0
if ! kubectl get namespace "$NS" >/dev/null 2>&1; then
  kubectl create namespace "$NS" >/dev/null
  created_ns=1
fi
created_ksas=()

# Remove the probe pods, the temporary policy and what this script created.
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  kubectl -n "$NS" delete pod g3-api g3-worker g3-migration --ignore-not-found --wait=false >/dev/null 2>&1 || true
  kubectl -n "$NS" delete networkpolicy g3-probe-egress --ignore-not-found >/dev/null 2>&1 || true
  if [ "$created_ns" -eq 1 ]; then
    kubectl delete namespace "$NS" --wait=false >/dev/null 2>&1 || true
  elif [ "${#created_ksas[@]}" -gt 0 ]; then
    kubectl -n "$NS" delete serviceaccount "${created_ksas[@]}" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: g3-probe-egress
spec:
  podSelector:
    matchLabels:
      b2b-starter/check: g3
  policyTypes: [Egress]
  egress:
    - to:
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: kube-dns
        - namespaceSelector:
            matchLabels:
              kubernetes.io/metadata.name: kube-system
          podSelector:
            matchLabels:
              k8s-app: node-local-dns
      ports: [{protocol: UDP, port: 53}, {protocol: TCP, port: 53}]
    - to:
        - ipBlock: {cidr: 0.0.0.0/0, except: [10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16]}
      ports: [{protocol: TCP, port: 443}]
    - to: [{ipBlock: {cidr: 169.254.169.254/32}}]
      ports: [{protocol: TCP, port: 80}]
    - to: [{ipBlock: {cidr: 169.254.169.252/32}}]
      ports: [{protocol: TCP, port: 988}]
EOF

for ksa in api worker migration; do
  if ! kubectl -n "$NS" get serviceaccount "$ksa" >/dev/null 2>&1; then
    kubectl -n "$NS" create serviceaccount "$ksa" >/dev/null
    kubectl -n "$NS" annotate serviceaccount "$ksa" \
      "iam.gke.io/gcp-service-account=b2b-$ksa@$SA_DOMAIN" >/dev/null
    created_ksas+=("$ksa")
  fi
  kubectl -n "$NS" delete pod "g3-$ksa" --ignore-not-found --wait=true >/dev/null
  kubectl -n "$NS" apply -f - >/dev/null <<EOF
{"apiVersion": "v1", "kind": "Pod",
 "metadata": {"name": "g3-$ksa", "labels": {"b2b-starter/check": "g3"}},
 "spec": {"serviceAccountName": "$ksa", "restartPolicy": "Never", "automountServiceAccountToken": false,
  "nodeSelector": {"iam.gke.io/gke-metadata-server-enabled": "true"},
  "securityContext": {"runAsNonRoot": true, "runAsUser": 1000, "runAsGroup": 1000, "seccompProfile": {"type": "RuntimeDefault"}},
  "containers": [{"name": "g3", "image": "$IMAGE", "command": ["sleep", "1800"],
   "env": [{"name": "HOME", "value": "/tmp"}],
   "securityContext": {"allowPrivilegeEscalation": false, "capabilities": {"drop": ["ALL"]}}}]}}
EOF
done
for ksa in api worker migration; do
  kubectl -n "$NS" wait --for=condition=Ready "pod/g3-$ksa" --timeout=10m >/dev/null
done

# t <label> <expect> <ksa> <shell command>: run the command in the pod of
# <ksa> and compare its exit code with the expected result.
t() {
  local label="$1" expect="$2" ksa="$3" cmd="$4" code=0
  kubectl -n "$NS" exec "g3-$ksa" -- bash -c "$cmd" >/dev/null 2>&1 || code=$?
  check "$ksa: $label" "$expect" "$code"
}

echo "== Pods with Workload Identity"
t "identity is b2b-api" allow api "gcloud auth list --format='value(account)' | grep -qx b2b-api@$SA_DOMAIN"
t "create an original" allow api "echo g3 | gcloud storage cp - gs://$B-originals/$PROBE"
t "read the original's metadata" allow api "gcloud storage objects describe gs://$B-originals/$PROBE"
t "write a stock upload" allow api "echo g3 | gcloud storage cp - gs://$B-catalog/$PROBE"
t "delete the stock upload" allow api "gcloud storage rm gs://$B-catalog/$PROBE"
t "write a private file" allow api "echo g3 | gcloud storage cp - gs://$B-files/$PROBE"
t "delete the private file" allow api "gcloud storage rm gs://$B-files/$PROBE"
t "list quote documents" allow api "gcloud storage ls gs://$B-quote-documents/"
t "write a quote document" deny api "echo g3 | gcloud storage cp - gs://$B-quote-documents/$PROBE"
t "read image results" deny api "gcloud storage ls gs://$B-image-results/"
t "read notification captures" deny api "gcloud storage ls gs://$B-notifications/"
t "publish to notifications" deny api "gcloud pubsub topics publish notifications --project=$PROJECT --message=g3"
t "sign a blob as itself (I5 signed URLs)" allow api "echo g3 > /tmp/in && gcloud iam service-accounts sign-blob /tmp/in /tmp/out --iam-account=b2b-api@$SA_DOMAIN"
t "sign a blob as the worker" deny api "echo g3 > /tmp/in && gcloud iam service-accounts sign-blob /tmp/in /tmp/out --iam-account=b2b-worker@$SA_DOMAIN"
t "read the runtime database URL" allow api "gcloud secrets versions access latest --secret=b2b-database-url --project=$PROJECT > /dev/null"
t "read the migration database URL" deny api "gcloud secrets versions access latest --secret=b2b-database-migration-url --project=$PROJECT > /dev/null"

t "identity is b2b-worker" allow worker "gcloud auth list --format='value(account)' | grep -qx b2b-worker@$SA_DOMAIN"
t "publish to notifications" allow worker "gcloud pubsub topics publish notifications --project=$PROJECT --message=g3-probe --attribute=g3=probe"
t "publish to quote-documents" allow worker "gcloud pubsub topics publish quote-documents --project=$PROJECT --message=g3-probe --attribute=g3=probe"
t "read an original (I1)" allow worker "gcloud storage cat gs://$B-originals/$PROBE"
t "create an original" deny worker "echo g3 | gcloud storage cp - gs://$B-originals/$PROBE.worker"
t "list image results (I4)" allow worker "gcloud storage ls gs://$B-image-results/"
t "list catalog objects (I4)" allow worker "gcloud storage ls gs://$B-catalog/"
t "write a catalog object" deny worker "echo g3 | gcloud storage cp - gs://$B-catalog/$PROBE"
t "read quote documents" deny worker "gcloud storage ls gs://$B-quote-documents/"
t "read the runtime database URL" allow worker "gcloud secrets versions access latest --secret=b2b-database-url --project=$PROJECT > /dev/null"
t "read the migration database URL" deny worker "gcloud secrets versions access latest --secret=b2b-database-migration-url --project=$PROJECT > /dev/null"

t "identity is b2b-migration" allow migration "gcloud auth list --format='value(account)' | grep -qx b2b-migration@$SA_DOMAIN"
t "read the migration database URL" allow migration "gcloud secrets versions access latest --secret=b2b-database-migration-url --project=$PROJECT > /dev/null"
t "read the runtime database URL" deny migration "gcloud secrets versions access latest --secret=b2b-database-url --project=$PROJECT > /dev/null"
t "read originals" deny migration "gcloud storage ls gs://$B-originals/"

# Remove the probe object with the operator's credentials.
gcloud storage rm "gs://$B-originals/$PROBE" --quiet >/dev/null 2>&1 || true

echo "== IAM Policy Troubleshooter: identities outside the cluster"
# tp <principal> <full resource name> <permission> <expect>
tp() {
  local who="$1" res="$2" perm="$3" expect="$4" access
  access=$(gcloud policy-intelligence troubleshoot-policy iam "$res" \
    --principal-email="$who@$SA_DOMAIN" --permission="$perm" \
    --format='value(overallAccessState)' 2>/dev/null || echo ERROR)
  case "$access" in
    CAN_ACCESS) check "$who: $perm on ${res##*/}" "$expect" 0 ;;
    CANNOT_ACCESS) check "$who: $perm on ${res##*/}" "$expect" 1 ;;
    *) printf 'FAIL unknown answer %s: %s %s %s\n' "$access" "$who" "$perm" "$res"; failures=$((failures + 1)) ;;
  esac
}
bucket() { echo "//storage.googleapis.com/projects/_/buckets/$B-$1"; }
secret_res() { echo "//secretmanager.googleapis.com/projects/$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')/secrets/$1"; }
# The troubleshooter reads an empty policy for Pub/Sub topics, so the topic
# boundary is checked only by the live pod checks above.

tp b2b-fn-image "$(bucket originals)" storage.objects.get allow
tp b2b-fn-image "$(bucket originals)" storage.objects.create deny
tp b2b-fn-image "$(bucket catalog)" storage.objects.create allow
tp b2b-fn-image "$(bucket catalog)" storage.objects.delete deny
tp b2b-fn-image "$(bucket image-results)" storage.objects.create allow
tp b2b-fn-image "$(bucket quote-documents)" storage.objects.get deny
tp b2b-fn-quote-document "$(bucket quote-documents)" storage.objects.create allow
tp b2b-fn-quote-document "$(bucket quote-documents)" storage.objects.delete allow
tp b2b-fn-quote-document "$(bucket originals)" storage.objects.get deny
tp b2b-fn-notification "$(bucket notifications)" storage.objects.create allow
tp b2b-fn-notification "$(bucket notifications)" storage.objects.delete allow
tp b2b-fn-notification "$(bucket quote-documents)" storage.objects.get deny
tp b2b-fn-notification "$(secret_res b2b-redis-password)" secretmanager.versions.access deny
tp b2b-trg-image "//cloudresourcemanager.googleapis.com/projects/$PROJECT" eventarc.events.receiveEvent allow
tp b2b-trg-image "$(bucket originals)" storage.objects.get deny
tp b2b-postgres "$(secret_res b2b-postgres-server-key)" secretmanager.versions.access allow
tp b2b-postgres "$(secret_res b2b-redis-password)" secretmanager.versions.access deny
tp b2b-redis "$(secret_res b2b-redis-password)" secretmanager.versions.access allow
tp b2b-redis "$(secret_res b2b-postgres-server-key)" secretmanager.versions.access deny
tp b2b-gke-node "$(bucket originals)" storage.objects.get deny
# The storefront reads only the secret of its revalidation route (#317).
tp b2b-storefront "$(secret_res b2b-revalidate-secret)" secretmanager.versions.access allow
tp b2b-storefront "$(secret_res b2b-database-url)" secretmanager.versions.access deny
tp b2b-storefront "$(secret_res b2b-jwt-secret)" secretmanager.versions.access deny
tp b2b-worker "$(secret_res b2b-revalidate-secret)" secretmanager.versions.access allow
tp b2b-api "$(secret_res b2b-revalidate-secret)" secretmanager.versions.access deny

echo "== Project defaults (B3)"
policy=$(gcloud projects get-iam-policy "$PROJECT" --format=json)
broad=$(python3 -I -c '
import json, sys
p = json.load(sys.stdin)
print(" ".join(sorted(m + "=" + b["role"] for b in p.get("bindings", []) for m in b["members"]
  if b["role"] in ("roles/editor", "roles/owner") and m.startswith("serviceAccount:"))))' <<<"$policy")
check "no service account holds roles/editor or roles/owner${broad:+ ($broad)}" allow "$([ -z "$broad" ] && echo 0 || echo 1)"
code=0
gcloud compute networks describe default --project="$PROJECT" >/dev/null 2>&1 || code=$?
check "the default network with its 0.0.0.0/0 firewall rules exists" deny "$code"
oslogin=$(gcloud compute project-info describe --project="$PROJECT" --format=json | python3 -I -c '
import json, sys
items = json.load(sys.stdin).get("commonInstanceMetadata", {}).get("items", [])
print(next((i["value"] for i in items if i["key"] == "enable-oslogin"), ""))')
check "project metadata enable-oslogin=TRUE (got ${oslogin:-none})" allow "$([ "$oslogin" = TRUE ] && echo 0 || echo 1)"

echo "failures=$failures"
exit "$failures"
