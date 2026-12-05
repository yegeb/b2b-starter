#!/usr/bin/env bash
# Static check of the Kubernetes manifests in infra/kubernetes. It needs no
# cloud access. CI runs it through check-static.sh.
# - Each manifest renders with sample values of MANIFEST_VARS (lib.sh).
# - No upper-case ${...} remains except the shell variables of config.yaml,
#   so a new placeholder cannot reach the cluster unrendered.
# - Each rendered manifest is valid YAML with apiVersion, kind and name.
# - render_manifest refuses an empty value.
# - The entrypoint script of config.yaml passes shellcheck and refuses a
#   missing or empty secret file.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
B2B_SESSION_LOG_DIR="$(mktemp -d)" source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK" "$LOG_DIR"' EXIT
failures=0
fail() { echo "FAIL $*"; failures=$((failures + 1)); }

for name in "${MANIFEST_VARS[@]}"; do
  export "$name=sample-$(tr '[:upper:]_' '[:lower:]-' <<<"$name")"
done
BACKEND_IMAGE="us-central1-docker.pkg.dev/p/r/backend@sha256:$(printf '0%.0s' {1..64})"
export BACKEND_IMAGE
export POSTGRES_HOST=10.10.0.10 REDIS_HOST=10.10.0.11

# Shell variables of the entrypoint script and the migration command.
SHELL_VARS='B2B_SECRETS:?B2B_SECRETS is not set'
for manifest in "$INFRA_DIR"/kubernetes/*.yaml; do
  base="$(basename "$manifest")"
  render_manifest "$base" > "$WORK/$base"
  leftover="$(grep -oE '\$\{[A-Z0-9_][^}]*\}' "$WORK/$base" | grep -vxF "\${$SHELL_VARS}" || true)"
  [ -z "$leftover" ] || fail "$base: unrendered $leftover"
  if ! ruby -ryaml -e '
    docs = YAML.load_stream(File.read(ARGV[0])).compact
    abort "no document" if docs.empty?
    docs.each { |d| abort "missing apiVersion, kind or name" unless d["apiVersion"] && d["kind"] && d.dig("metadata", "name") }
    puts docs.map { |d| "#{d["kind"]}/#{d["metadata"]["name"]}" }.join(" ")' "$WORK/$base"; then
    fail "$base: invalid manifest"
  fi
done

if (export PROJECT_ID="" && render_manifest secrets.yaml >/dev/null 2>&1); then
  fail "render_manifest accepted an empty PROJECT_ID"
fi
# A backend release without a storefront image renders the backend
# manifests, and refuses the storefront manifest.
if ! STOREFRONT_IMAGE="" STOREFRONT_RELEASE_ID="" render_manifest api.yaml >/dev/null; then
  fail "render_manifest refused api.yaml without a storefront image"
fi
if STOREFRONT_IMAGE="" render_manifest storefront.yaml >/dev/null 2>&1; then
  fail "render_manifest accepted storefront.yaml without a storefront image"
fi

# The route sends every Medusa prefix to the API and the rest to the shop.
if ! ruby -ryaml -e '
  route = YAML.load_stream(File.read(ARGV[0])).compact.find { |d| d["kind"] == "HTTPRoute" }
  api, shop = route["spec"]["rules"]
  paths = api["matches"].map { |m| m["path"]["value"] }.sort
  want = %w[/admin /app /auth /cloud /health /hooks /rbac /static /store]
  abort "API paths #{paths}" unless paths == want && api["backendRefs"] == [{"name" => "api", "port" => 9000}]
  abort "shop rule" unless shop["matches"] == [{"path" => {"type" => "PathPrefix", "value" => "/"}}] &&
    shop["backendRefs"] == [{"name" => "storefront", "port" => 8000}]' "$WORK/gateway.yaml"; then
  fail "gateway.yaml: wrong path routing"
fi
# Every response carries HSTS, and the Gateway uses the TLS 1.2 policy.
if ! ruby -ryaml -e '
  docs = YAML.load_stream(File.read(ARGV[0])).compact
  route = docs.find { |d| d["kind"] == "HTTPRoute" }
  hsts = {"type" => "ResponseHeaderModifier", "responseHeaderModifier" => {"set" => [{"name" => "Strict-Transport-Security", "value" => "max-age=31536000"}]}}
  abort "HSTS" unless route["spec"]["rules"].all? { |r| r["filters"] == [hsts] }
  policy = docs.find { |d| d["kind"] == "GCPGatewayPolicy" }
  abort "TLS policy" unless policy && policy["spec"]["default"] == {"sslPolicy" => "b2b-gateway-tls"} &&
    policy["spec"]["targetRef"] == {"group" => "gateway.networking.k8s.io", "kind" => "Gateway", "name" => "b2b"}' "$WORK/gateway.yaml"; then
  fail "gateway.yaml: missing HSTS or TLS policy"
fi

# API scaling (K5, #69): the Deployment leaves the replica count to the HPA or
# the fixed mode, the HPA scales from one to eight pods, the budget never
# blocks a drain of one replica, and a rollout keeps every pod below four
# replicas but may stop one old pod from four on, so it cannot wait forever
# for room on a full node.
if ! ruby -ryaml -e '
  api = YAML.load_stream(File.read(ARGV[0])).compact
  dep = api.find { |d| d["kind"] == "Deployment" }
  pdb = api.find { |d| d["kind"] == "PodDisruptionBudget" }
  hpa = YAML.load_stream(File.read(ARGV[1])).compact.find { |d| d["kind"] == "HorizontalPodAutoscaler" }
  abort "replicas set" if dep["spec"].key?("replicas")
  abort "budget" unless pdb && pdb["spec"] == {"maxUnavailable" => 1, "selector" => {"matchLabels" => dep["spec"]["selector"]["matchLabels"]}}
  abort "bounds" unless hpa["spec"]["minReplicas"] == 1 && hpa["spec"]["maxReplicas"] == 8 && hpa["spec"]["scaleTargetRef"]["name"] == "api"
  abort "rollout" unless dep["spec"]["strategy"] == {"type" => "RollingUpdate", "rollingUpdate" => {"maxSurge" => 1, "maxUnavailable" => "25%"}}' \
  "$WORK/api.yaml" "$WORK/api-autoscaling.yaml"; then
  fail "api.yaml or api-autoscaling.yaml: wrong API scaling"
fi

# Node cap and CPU request (#69), from the requests measured on an
# e2-standard-2 node on 5 December 2026: 1930m allocatable, 613m of per-node
# system pods, 206m of the cluster's single system pods. The API request must
# keep a third API pod off any node, the baseline (one API pod with the
# storefront, the worker and the single system pods) and the migration Job
# must fit on one node, four nodes must hold all but the last HPA pod (the
# node with the storefront takes one API pod), and the HPA trigger stays at
# about 210m, as with 70 % of the earlier 300m.
if ! ruby -ryaml -e '
  load = lambda { |f, kind| YAML.load_stream(File.read(f)).compact.select { |d| d["kind"] == kind } }
  milli = lambda { |v| v.to_s.end_with?("m") ? v.to_i : (v.to_f * 1000).round }
  request = lambda { |d| milli.call(d["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]["cpu"]) }
  api = request.call(load.call(ARGV[0], "Deployment")[0])
  store = request.call(load.call(ARGV[1], "Deployment")[0])
  worker = request.call(load.call(ARGV[2], "Deployment")[0])
  job = milli.call(load.call(ARGV[3], "Job")[0]["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]["cpu"])
  hpa = load.call(ARGV[4], "HorizontalPodAutoscaler")[0]
  tf = File.read(ARGV[5])
  block = lambda { |name| tf[/variable "#{name}" \{.*?\n\}/m] or abort "no variable #{name}" }
  nodes = block.call("max_node_count")[/default\s*=\s*(\d+)/, 1].to_i
  limit = block.call("max_node_count")[/max_node_count <= (\d+)/, 1].to_i
  type = block.call("node_machine_type")[/default\s*=\s*"([^"]+)"/, 1]
  alloc = {"e2-standard-2" => 1930}.fetch(type) { abort "measure the allocatable CPU of #{type} first" }
  system, single = 613, 206
  free = alloc - system
  abort "default #{nodes} above the validation #{limit}" if nodes > limit
  abort "three #{api}m API pods fit in #{free}m" if 3 * api <= free
  base = system + single + api + store + worker
  abort "baseline #{base}m and the Job do not fit #{alloc}m" if base + job > alloc
  first = (free - single - store - worker) / api
  total = first + (nodes - 1) * (free / api)
  max = hpa["spec"]["maxReplicas"]
  abort "#{nodes} nodes hold #{total} API pods, the HPA wants #{max}" if total < max - 1
  trigger = api * hpa["spec"]["metrics"][0]["resource"]["target"]["averageUtilization"] / 100.0
  abort "HPA trigger #{trigger}m" unless (200..220).cover?(trigger)' \
  "$WORK/api.yaml" "$WORK/storefront.yaml" "$WORK/worker.yaml" "$WORK/migration-job.yaml" "$WORK/api-autoscaling.yaml" \
  "$INFRA_DIR/terraform/session/variables.tf"; then
  fail "api.yaml, api-autoscaling.yaml or session/variables.tf: API request, HPA trigger or node cap"
fi

# Node spread (#69): the scheduler never puts two API pods more on one node
# than on another, counts only the pods of one ReplicaSet and skips the nodes
# that the pod cannot use because of a taint.
if ! ruby -ryaml -e '
  dep = YAML.load_stream(File.read(ARGV[0])).compact.find { |d| d["kind"] == "Deployment" }
  want = [{"maxSkew" => 1, "topologyKey" => "kubernetes.io/hostname", "whenUnsatisfiable" => "DoNotSchedule",
           "nodeTaintsPolicy" => "Honor", "labelSelector" => {"matchLabels" => dep["spec"]["selector"]["matchLabels"]},
           "matchLabelKeys" => ["pod-template-hash"]}]
  abort "spread" unless dep["spec"]["template"]["spec"]["topologySpreadConstraints"] == want' "$WORK/api.yaml"; then
  fail "api.yaml: API pods not spread over the nodes"
fi

# Keep-alive (#196): the API preloads the timeout module, which the backend
# build compiles from apps/backend/src to /app/src, and the storefront keeps
# idle connections longer than the load balancer's 600 s. The API also sets
# the 64 MiB semi-space that reduces the garbage collection CPU (#69).
if ! ruby -ryaml -e '
  env = lambda { |file, kind| YAML.load_stream(File.read(file)).compact.find { |d| d["kind"] == kind }["spec"]["template"]["spec"]["containers"][0]["env"].to_h { |e| [e["name"], e["value"]] } }
  api = env.call(ARGV[0], "Deployment")
  abort "api" unless api["NODE_OPTIONS"] == "--require=/app/src/preload/http-keep-alive.js --max-semi-space-size=64" && File.file?(ARGV[2])
  store = env.call(ARGV[1], "Deployment")
  abort "storefront" unless store["KEEP_ALIVE_TIMEOUT"].to_i > 600_000' \
  "$WORK/api.yaml" "$WORK/storefront.yaml" "$INFRA_DIR/../apps/backend/src/preload/http-keep-alive.ts"; then
  fail "api.yaml or storefront.yaml: keep-alive timeouts"
fi

# The entrypoint script, run outside a container with a temporary directory.
ruby -ryaml -e 'puts YAML.load_stream(File.read(ARGV[0])).find { |d| d["metadata"]["name"] == "backend-entrypoint" }["data"]["entrypoint.sh"]' \
  "$WORK/config.yaml" > "$WORK/entrypoint.sh"
shellcheck -s sh "$WORK/entrypoint.sh" || fail "entrypoint.sh: shellcheck"
mkdir -p "$WORK/secrets"
sed "s|/var/run/b2b/secrets|$WORK/secrets|" "$WORK/entrypoint.sh" > "$WORK/entrypoint-test.sh"
printf 'postgres://u:p@h/db' > "$WORK/secrets/database-url"
printf 'ca' > "$WORK/secrets/ca.crt"
out="$(B2B_SECRETS='database-url=DATABASE_URL' sh "$WORK/entrypoint-test.sh" sh -c 'printf %s "$DATABASE_URL"')"
[ "$out" = 'postgres://u:p@h/db' ] || fail "entrypoint.sh did not export DATABASE_URL"
: > "$WORK/secrets/redis-url"
B2B_SECRETS='database-url=DATABASE_URL redis-url=REDIS_URL' sh "$WORK/entrypoint-test.sh" true 2>/dev/null &&
  fail "entrypoint.sh accepted an empty secret file"
B2B_SECRETS='jwt-secret=JWT_SECRET' sh "$WORK/entrypoint-test.sh" true 2>/dev/null &&
  fail "entrypoint.sh accepted a missing secret file"
sh "$WORK/entrypoint-test.sh" true 2>/dev/null && fail "entrypoint.sh ran without B2B_SECRETS"
rm "$WORK/secrets/ca.crt"
B2B_SECRETS='database-url=DATABASE_URL' sh "$WORK/entrypoint-test.sh" true 2>/dev/null &&
  fail "entrypoint.sh ran without the CA certificate"

echo "manifest failures=$failures"
exit "$failures"
