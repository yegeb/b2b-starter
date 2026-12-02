#!/usr/bin/env bash
# Verify that the GKE control plane has no public IP access (G2, review
# finding B2). It needs a running session.
#
# - The cluster configuration has a private IP endpoint only, authorized
#   networks on with no entry and no Google Cloud public ranges, and the
#   DNS-based endpoint open to IAM-authorized callers.
# - kubectl reaches the API server through the DNS-based endpoint.
# - kubectl with credentials for the IP endpoint cannot reach it from here.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

failures=0
check() {
  if [ "$2" = "$3" ]; then
    echo "PASS $1: $2"
  else
    echo "FAIL $1: got $2, expected $3"
    failures=$((failures + 1))
  fi
}

config=$(gcloud container clusters describe "$CLUSTER" --zone="$ZONE" --project="$PROJECT" --format=json)
field() {
  python3 -I -c '
import json, sys
value = json.loads(sys.argv[2])
for key in sys.argv[1].split("."):
    value = value.get(key) if isinstance(value, dict) else None
print("" if value is None else json.dumps(value))' "$1" "$config"
}

check "private IP endpoint only (enablePrivateEndpoint)" "$(field privateClusterConfig.enablePrivateEndpoint)" true
check "authorized networks enabled" "$(field masterAuthorizedNetworksConfig.enabled)" true
cidrs=$(field masterAuthorizedNetworksConfig.cidrBlocks)
[ "$cidrs" = "[]" ] && cidrs=""
check "authorized network entries" "${cidrs:-none}" none
check "Google Cloud public ranges allowed" "$(field masterAuthorizedNetworksConfig.gcpPublicCidrsAccessEnabled)" false
check "DNS endpoint accepts external traffic" \
  "$(field controlPlaneEndpointsConfig.dnsEndpointConfig.allowExternalTraffic)" true
echo "     DNS endpoint: $(field controlPlaneEndpointsConfig.dnsEndpointConfig.endpoint)"
echo "     private IP endpoint: $(field privateClusterConfig.privateEndpoint)"

code=0
kube_credentials >/dev/null 2>&1
kubectl get --raw /readyz --request-timeout=20s >/dev/null 2>&1 || code=$?
check "kubectl through the DNS endpoint (exit code)" "$code" 0

# Credentials for the IP endpoint, in a separate kubeconfig.
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
code=0
KUBECONFIG="$WORK/kubeconfig" gcloud container clusters get-credentials "$CLUSTER" \
  --zone="$ZONE" --project="$PROJECT" >/dev/null 2>&1 || true
server=$(KUBECONFIG="$WORK/kubeconfig" kubectl config view --minify -o jsonpath='{.clusters[0].cluster.server}' 2>/dev/null || true)
echo "     IP endpoint kubeconfig server: ${server:-none}"
if [ -n "$server" ]; then
  KUBECONFIG="$WORK/kubeconfig" kubectl get --raw /readyz --request-timeout=15s >/dev/null 2>&1 || code=$?
  check "kubectl through the IP endpoint from this machine is refused" "$([ "$code" -ne 0 ] && echo refused || echo reached)" refused
fi

echo "failures=$failures"
exit "$failures"
