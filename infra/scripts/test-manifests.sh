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
# The manifests of the default sizing profile. The capacity test below
# renders the API manifests of each profile.
SIZING=default load_sizing
BACKEND_IMAGE="us-central1-docker.pkg.dev/p/r/backend@sha256:$(printf '0%.0s' {1..64})"
export BACKEND_IMAGE
export POSTGRES_HOST=10.10.0.10 REDIS_HOST=10.10.0.11 KUBE_API_ENDPOINT=10.10.0.50

# Shell variables of the entrypoint script and the migration command, as
# literal text.
# shellcheck disable=SC2016
SHELL_VARS="$(printf '%s\n' '${B2B_SECRETS:?B2B_SECRETS is not set}' '${B2B_SERVER_NODE_OPTIONS:-}')"
for manifest in "$INFRA_DIR"/kubernetes/*.yaml; do
  base="$(basename "$manifest")"
  render_manifest "$base" > "$WORK/$base"
  leftover="$(grep -oE '\$\{[A-Z0-9_][^}]*\}' "$WORK/$base" | grep -vxF "$SHELL_VARS" || true)"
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
# The load balancer sends each request to the less busy of two pods (#294).
if ! ruby -ryaml -e '
  docs = YAML.load_stream(File.read(ARGV[0])).compact
  policy = docs.find { |d| d["kind"] == "GCPTrafficDistributionPolicy" }
  refs = %w[api storefront].map { |name| {"group" => "", "kind" => "Service", "name" => name} }
  abort "endpoint policy" unless policy && policy["spec"]["default"] == {"localityLbAlgorithm" => "LEAST_REQUEST"} &&
    policy["spec"]["targetRefs"] == refs' "$WORK/gateway.yaml"; then
  fail "gateway.yaml: missing LEAST_REQUEST policy"
fi

# kube-system budgets (#211, #69): one pod of each GKE system Deployment may
# stop at a time, so the cluster autoscaler can drain a node, and the release
# applies them.
if ! ruby -ryaml -e '
  docs = YAML.load_stream(File.read(ARGV[0])).compact
  apps = %w[kube-dns kube-dns-autoscaler konnectivity-agent konnectivity-agent-autoscaler metrics-server event-exporter glbc antrea-controller-autoscaler]
  docs.each do |d|
    abort "#{d["metadata"]["name"]}: kind or namespace" unless d["kind"] == "PodDisruptionBudget" && d["metadata"]["namespace"] == "kube-system"
    abort "#{d["metadata"]["name"]}: spec" unless d["spec"]["maxUnavailable"] == 1 && d["spec"].keys.sort == %w[maxUnavailable selector] && d["spec"]["selector"]["matchLabels"].keys == ["k8s-app"]
  end
  got = docs.map { |d| d["spec"]["selector"]["matchLabels"]["k8s-app"] }
  abort "apps #{got}" unless got.sort == apps.sort' \
  "$WORK/kube-system-pdbs.yaml"; then
  fail "kube-system-pdbs.yaml: wrong kube-system budgets"
fi
if ! grep -q '^  render api-headroom.yaml | kubectl apply -f -$' "$INFRA_DIR/scripts/deploy-release.sh"; then
  fail "deploy-release.sh does not apply api-headroom.yaml"
fi
# Headroom re-pack (#301): the release applies the Job with the placeholders
# and the script in its ConfigMap, and removes both without placeholders.
# shellcheck disable=SC2016 # the pattern is literal script text
if ! grep -q '^  render api-headroom-repack.yaml | kubectl apply -f -$' "$INFRA_DIR/scripts/deploy-release.sh" ||
  ! grep -q -- '--from-file=api-headroom-repack.mjs="$MANIFESTS/api-headroom-repack.mjs"' "$INFRA_DIR/scripts/deploy-release.sh" ||
  ! grep -q '^  render api-headroom-repack.yaml | kubectl delete --ignore-not-found -f -$' "$INFRA_DIR/scripts/deploy-release.sh"; then
  fail "deploy-release.sh does not apply and remove api-headroom-repack.yaml"
fi
# The Job reads and evicts only what it needs, reaches only the control
# plane, never makes the cluster autoscaler add a node for itself, and runs
# the script of the ConfigMap with the backend image under the restricted
# Pod Security Standard.
if ! ruby -ryaml -e '
  docs = YAML.load_stream(File.read(ARGV[0])).compact
  find = lambda { |kind| docs.select { |d| d["kind"] == kind }.tap { |l| abort "#{kind} count" unless l.size == 1 }[0] }
  sa, cron, prio, policy = %w[ServiceAccount CronJob PriorityClass NetworkPolicy].map { |k| find.call(k) }
  abort "service account" unless sa["metadata"]["namespace"] == "b2b" && sa["automountServiceAccountToken"] == false
  abort "cluster role" unless find.call("ClusterRole")["rules"] == [{"apiGroups" => [""], "resources" => %w[pods nodes], "verbs" => %w[get list]}]
  abort "role" unless find.call("Role")["rules"] == [{"apiGroups" => [""], "resources" => ["pods/eviction"], "verbs" => ["create"]}]
  subject = [{"kind" => "ServiceAccount", "name" => sa["metadata"]["name"], "namespace" => "b2b"}]
  abort "bindings" unless %w[ClusterRoleBinding RoleBinding].all? { |k| find.call(k)["subjects"] == subject } &&
    find.call("ClusterRoleBinding")["roleRef"]["name"] == find.call("ClusterRole")["metadata"]["name"] &&
    find.call("RoleBinding")["roleRef"]["name"] == find.call("Role")["metadata"]["name"]
  abort "priority #{prio}" unless prio["value"] < -10 && prio["preemptionPolicy"] == "Never" && prio["globalDefault"] == false
  abort "schedule" unless cron["spec"]["concurrencyPolicy"] == "Forbid" && cron["spec"]["jobTemplate"]["spec"]["backoffLimit"] == 0
  template = cron["spec"]["jobTemplate"]["spec"]["template"]
  pod = template["spec"]
  abort "pod identity" unless pod["serviceAccountName"] == sa["metadata"]["name"] && pod["automountServiceAccountToken"] == true &&
    pod["priorityClassName"] == prio["metadata"]["name"] && pod["restartPolicy"] == "Never"
  abort "pod security" unless pod["securityContext"]["runAsNonRoot"] == true && pod["securityContext"]["seccompProfile"] == {"type" => "RuntimeDefault"}
  c = pod["containers"][0]
  abort "container security" unless c["securityContext"] == {"allowPrivilegeEscalation" => false, "readOnlyRootFilesystem" => true, "capabilities" => {"drop" => ["ALL"]}}
  api_image = YAML.load_stream(File.read(ARGV[1])).compact.find { |d| d["kind"] == "Deployment" }["spec"]["template"]["spec"]["containers"][0]["image"]
  abort "image" unless c["image"] == api_image
  mount = c["volumeMounts"].find { |m| m["name"] == "script" }
  volume = pod["volumes"].find { |v| v["name"] == "script" }
  abort "script" unless c["command"] == ["node", "#{mount["mountPath"]}/api-headroom-repack.mjs"] && mount["readOnly"] == true &&
    volume == {"name" => "script", "configMap" => {"name" => "api-headroom-repack"}}
  abort "requests" unless c["resources"]["requests"]["cpu"].to_i <= 20 && c["resources"]["requests"]["cpu"].end_with?("m")
  abort "network policy" unless policy["spec"]["podSelector"]["matchLabels"] == template["metadata"]["labels"] &&
    policy["spec"]["policyTypes"] == ["Egress"] && !policy["spec"].key?("ingress") &&
    policy["spec"]["egress"] == [{"to" => [{"ipBlock" => {"cidr" => "10.10.0.50/32"}}], "ports" => [{"protocol" => "TCP", "port" => 443}]}]' \
  "$WORK/api-headroom-repack.yaml" "$WORK/api.yaml"; then
  fail "api-headroom-repack.yaml: wrong access, priority or pod of the re-pack Job"
fi
if ! grep -q '^    render storefront-autoscaling.yaml | kubectl apply -f -$' "$INFRA_DIR/scripts/deploy-release.sh"; then
  fail "deploy-release.sh does not apply storefront-autoscaling.yaml"
fi
if ! grep -qE '^for manifest in .* kube-system-pdbs\.yaml; do$' "$INFRA_DIR/scripts/deploy-release.sh"; then
  fail "deploy-release.sh does not apply kube-system-pdbs.yaml"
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
  steps = %w[scaleUp scaleDown].map { |k| hpa["spec"]["behavior"][k]["policies"] }
  abort "step" unless steps.all? { |p| p == [{"type" => "Pods", "value" => 1, "periodSeconds" => 60}] }
  abort "rollout" unless dep["spec"]["strategy"] == {"type" => "RollingUpdate", "rollingUpdate" => {"maxSurge" => 1, "maxUnavailable" => "25%"}}' \
  "$WORK/api.yaml" "$WORK/api-autoscaling.yaml"; then
  fail "api.yaml or api-autoscaling.yaml: wrong API scaling"
fi

# Capacity of each sizing profile (#69), from the requests measured on an
# e2-standard-2 node on 5 December 2026: 613m of per-node system pods and
# 206m of the cluster's single system pods. The allocatable CPU follows the
# GKE reservation: 1930m of e2-standard-2 (measured) and 3920m of
# e2-standard-4. For each profile, with the node pool of its session
# variables and the PostgreSQL VM of its persistent variables:
# - the nodes at the cap, the PostgreSQL VM, the Redis VM and the Locust VM
#   (2) fit the 32 vCPU of CPUS_ALL_REGIONS, and the T2D machines among them
#   fit the 24 vCPU of the T2D quota (#309);
# - a node pool whose cap leaves less than one node of either quota free
#   is a fixed pool (fixed_node_pool): the cluster autoscaler does not count
#   a node that it drains, so a scale-up during a drain would exceed the
#   quota and leave the pool in a backoff of 20 to 30 minutes (#341);
# - the API pods that fit on a node by request, at the mean use of 600m
#   under load, fit the CPU of the node, so the cluster autoscaler adds a
#   node before the pods of a node need more CPU than it has;
# - the baseline (the HPA minimum of API pods with the storefront, the
#   worker and the single system pods) and the migration Job fit on one
#   node;
# - the nodes at the cap hold all but the last HPA pod (the node with the
#   storefront takes fewer API pods);
# - the HPA trigger stays near 210m on default and 280m on trial-max;
# - PostgreSQL max_connections holds the pool of the profile
#   (DATABASE_POOL_MAX) for each API pod at the HPA maximum, the API surge
#   pod, the worker and its surge pod, ten connections of the migration Job
#   (the knex default: it reads no ConfigMap), three reserved connections
#   and ten for an operator;
# - the Cloud NAT ports of the VMs at the peak fit the 64,512 of one address,
#   and the Locust VM has two ports for each user of the profile's peak.
capacity() {
  local profile="$1"
  local dir="$WORK/sizing-$profile"
  mkdir -p "$dir"
  (
    SIZING="$profile" load_sizing
    for base in api.yaml api-autoscaling.yaml api-headroom.yaml storefront.yaml storefront-autoscaling.yaml worker.yaml migration-job.yaml config.yaml; do
      render_manifest "$base" > "$dir/$base"
    done
  ) || return 1
  ruby -ryaml - "$profile" "$dir" "$INFRA_DIR/terraform" <<'RUBY'
profile, dir, tf = ARGV
load = lambda { |f, kind| YAML.load_stream(File.read("#{dir}/#{f}")).compact.select { |d| d["kind"] == kind } }
milli = lambda { |v| v.to_s.end_with?("m") ? v.to_i : (v.to_f * 1000).round }
request = lambda { |d| milli.call(d["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]["cpu"]) }
# Variable defaults of a root, replaced by the values of the profile's file.
vars = lambda do |root|
  blocks = File.read("#{tf}/#{root}/variables.tf").split(/^variable /)
  default = /^\s*default\s*=\s*("[^"]*"|\d+|true|false)\s*$/
  values = blocks.select { |b| b[default] }.map { |b| [b[/\A"(\w+)"/, 1], b[default, 1]] }.to_h
  file = "#{tf}/#{root}/sizing/#{profile}.tfvars"
  abort "no #{file}" if profile != "default" && !File.file?(file)
  if File.file?(file)
    set = File.read(file).scan(/^\s*(\w+)\s*=\s*("[^"]*"|\d+|true|false)\s*$/).to_h
    declared = blocks.map { |b| b[/\A"(\w+)"/, 1] }.compact
    abort "#{file} sets undeclared #{set.keys - declared}" unless (set.keys - declared).empty?
    values.merge!(set)
  end
  values.transform_values { |v| v.start_with?('"') ? v[1..-2] : %w[true false].include?(v) ? v == "true" : v.to_i }
end
session, persistent = vars.call("session"), vars.call("persistent")
vcpus = {"e2-medium" => 2, "e2-small" => 2, "e2-standard-2" => 2, "e2-standard-4" => 4, "t2d-standard-4" => 4, "c2d-standard-4" => 4}
alloc = {"e2-standard-2" => 1930, "e2-standard-4" => 3920, "t2d-standard-4" => 3920}
peak_users = {"default" => 100, "trial-max" => 1500}.fetch(profile) { abort "no peak user count for #{profile}" }
type, nodes = session["node_machine_type"], session["max_node_count"]
cpu = alloc.fetch(type) { abort "measure the allocatable CPU of #{type} first" }
api = request.call(load.call("api.yaml", "Deployment")[0])
store_dep = load.call("storefront.yaml", "Deployment")[0]
abort "storefront replicas set" if store_dep["spec"].key?("replicas")
store_hpa = load.call("storefront-autoscaling.yaml", "HorizontalPodAutoscaler")[0]
stores, stores_max = store_hpa["spec"]["minReplicas"], store_hpa["spec"]["maxReplicas"]
abort "storefront pods #{stores.inspect} to #{stores_max.inspect}" unless stores.is_a?(Integer) && stores >= 1 && stores_max.is_a?(Integer) && stores_max >= stores
store_req = request.call(store_dep)
worker = request.call(load.call("worker.yaml", "Deployment")[0])
job = milli.call(load.call("migration-job.yaml", "Job")[0]["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]["cpu"])
hpa = load.call("api-autoscaling.yaml", "HorizontalPodAutoscaler")[0]
max = hpa["spec"]["maxReplicas"]
total_vcpu = nodes * vcpus.fetch(type) + vcpus.fetch(persistent["postgres_machine_type"]) + vcpus.fetch(persistent["redis_machine_type"]) + 2
abort "#{total_vcpu} vCPU at the peak, above 32" if total_vcpu > 32
t2d_vcpu = [[type, nodes], [persistent["postgres_machine_type"], 1], [persistent["redis_machine_type"], 1]].sum { |t, n| t.start_with?("t2d-") ? n * vcpus.fetch(t) : 0 }
abort "#{t2d_vcpu} T2D vCPU at the peak, above 24" if t2d_vcpu > 24
spare = [32 - total_vcpu, type.start_with?("t2d-") ? 24 - t2d_vcpu : 32].min
if spare < vcpus.fetch(type) && session["fixed_node_pool"] != true
  abort "#{spare} vCPU of quota left at the cap of #{nodes} nodes, less than one #{type} node: set fixed_node_pool = true (#341)"
end
system, single, mean_use = 613, 206, 600
free = cpu - system
per_node = free / api
abort "#{per_node} #{api}m API pods fit on a node and use #{per_node * mean_use}m of #{free}m" if per_node * mean_use > free
abort "no API pod fits on a node" if per_node < 1
min = hpa["spec"]["minReplicas"]
abort "HPA minimum #{min.inspect}" unless min.is_a?(Integer) && min >= 1 && min <= max
# The storefront pods are on different nodes (the spread rule, checked
# below). The baseline node runs the HPA minimum of API pods, a storefront
# pod and the single system pods; the worker prefers a storefront node, so
# it runs on the second storefront node, or on the baseline node when the
# profile has one storefront pod. The second baseline node holds the API
# headroom. The migration Job fits next to one of them.
abort "#{stores} storefront pods on #{nodes} nodes" if stores_max > nodes
worker_node = stores >= 2 ? 1 : 0
base = system + single + min * api + store_req + (worker_node == 0 ? worker : 0)
abort "baseline of #{min} API pods #{base}m does not fit #{cpu}m" if base > cpu
spare = load.call("api-headroom.yaml", "Deployment")[0]["spec"]["replicas"]
second = system + (stores >= 2 ? store_req : 0) + (worker_node == 1 ? worker : 0) + spare.to_i * api
abort "second baseline node #{second}m does not fit #{cpu}m" if (stores >= 2 || spare.to_i > 0) && second > cpu
abort "the migration Job fits no baseline node" if [base, (stores >= 2 || spare.to_i > 0) ? second : cpu].min + job > cpu
# API slots at the peak, node by node.
used = Array.new(nodes, 0)
used[0] += single
stores.times { |i| used[i] += store_req }
used[worker_node] += worker
slots = used.map { |u| (free - u) / api }
held = slots.sum
abort "#{nodes} nodes hold #{held} API pods (#{slots.join(" + ")}), the HPA wants #{max}" if held < max - 1
# Slots above the HPA maximum stay with sleeping placeholders at the peak,
# and the API pods crowd the other nodes: in f-cap 20 API pods had 24 slots,
# and the busiest node ran at 100 % CPU with the pool at 72.5 % (#294).
abort "#{held - max} API slots (#{slots.join(" + ")}) stay idle above the HPA maximum #{max}" if held > max
trigger = api * hpa["spec"]["metrics"][0]["resource"]["target"]["averageUtilization"] / 100.0
# The default profile scales at about 212m (#69). Trial-max scales at
# 280m (40 % of 700m), the combination confirmed in #346.
abort "HPA trigger #{trigger}m" unless {"default" => 200..220, "trial-max" => 270..290}.fetch(profile).cover?(trigger)
up_pods, down_pods, up_period = {"default" => [1, 1, 60], "trial-max" => [16, 8, 15]}.fetch(profile)
up = hpa["spec"]["behavior"]["scaleUp"]
down = hpa["spec"]["behavior"]["scaleDown"]
abort "HPA scale-up #{up}" unless up["stabilizationWindowSeconds"] == 0 &&
  up["policies"] == [{"type" => "Pods", "value" => up_pods, "periodSeconds" => up_period}]
abort "HPA scale-down #{down}" unless down["stabilizationWindowSeconds"] == 300 &&
  down["policies"] == [{"type" => "Pods", "value" => down_pods, "periodSeconds" => 60}]
# API headroom (#69): placeholders of exactly an API pod, at most one node of
# them, below every other pod and above the autoscaler cutoff of -10.
room = load.call("api-headroom.yaml", "Deployment")[0]
prio = load.call("api-headroom.yaml", "PriorityClass")[0]
spare = room["spec"]["replicas"]
abort "headroom pods #{spare.inspect}" unless spare.is_a?(Integer) && spare >= 0 && spare <= per_node
pod = room["spec"]["template"]["spec"]
api_res = load.call("api.yaml", "Deployment")[0]["spec"]["template"]["spec"]["containers"][0]["resources"]["requests"]
abort "headroom requests #{pod["containers"][0]["resources"]["requests"]}" unless pod["containers"][0]["resources"]["requests"] == api_res
abort "headroom priority" unless pod["priorityClassName"] == prio["metadata"]["name"] && prio["value"] < 0 && prio["value"] > -10 &&
  prio["preemptionPolicy"] == "Never" && prio["globalDefault"] == false
abort "headroom pod" unless pod["automountServiceAccountToken"] == false && !pod.key?("volumes") && !pod.key?("serviceAccountName") &&
  pod["terminationGracePeriodSeconds"] == 0 && room["spec"]["template"]["metadata"]["labels"]["app.kubernetes.io/component"] == "api-headroom"
abort "headroom strategy #{room["spec"]["strategy"].inspect}" unless room["spec"]["strategy"] == { "type" => "Recreate" }
# Storefront (#294): its request keeps a node with a storefront pod below
# the API slots of a full node, its pods spread hard over the nodes, its
# priority lets a new storefront pod take an API slot at the peak, and its
# HPA, where the profile has one, scales only above the use of a pod at the
# f-cap plateau (570m).
sf = store_dep["spec"]["template"]["spec"]
sf_spread = [{"maxSkew" => 1, "topologyKey" => "kubernetes.io/hostname", "whenUnsatisfiable" => "DoNotSchedule",
              "nodeTaintsPolicy" => "Honor", "labelSelector" => {"matchLabels" => store_dep["spec"]["selector"]["matchLabels"]},
              "matchLabelKeys" => ["pod-template-hash"]}]
abort "storefront spread" unless sf["topologySpreadConstraints"] == sf_spread
# The 700m trial-max profile can pack four API pods next to a storefront.
# The confirmation in #346 checked this profile at 22 ready API pods.
# Keep the stricter storefront capacity check for other profiles.
confirmed_trial_layout = profile == "trial-max" && type == "t2d-standard-4" && nodes == 6 &&
  api == 700 && store_req == 500 && stores == 2 && max == 22
if held == max && per_node * api + store_req <= free && !confirmed_trial_layout
  abort "a storefront pod fits next to #{per_node} API pods"
end
sf_prio = load.call("storefront.yaml", "PriorityClass")[0]
abort "storefront priority" unless sf["priorityClassName"] == sf_prio["metadata"]["name"] && sf_prio["value"] > 0 &&
  sf_prio["preemptionPolicy"] == "PreemptLowerPriority" && sf_prio["globalDefault"] == false
abort "storefront HPA target" unless stores_max == stores || store_req * store_hpa["spec"]["metrics"][0]["resource"]["target"]["averageUtilization"] / 100 > 570 &&
  store_hpa["spec"]["scaleTargetRef"] == {"apiVersion" => "apps/v1", "kind" => "Deployment", "name" => "storefront"}
store_term = {"topologyKey" => "kubernetes.io/hostname", "labelSelector" => {"matchLabels" => store_dep["spec"]["selector"]["matchLabels"]}}
affinity = load.call("worker.yaml", "Deployment")[0]["spec"]["template"]["spec"].dig("affinity", "podAffinity", "preferredDuringSchedulingIgnoredDuringExecution", 0, "podAffinityTerm")
abort "worker affinity" unless affinity == store_term
# The placeholders prefer the storefront nodes too (#301), and only prefer
# them: a hard rule would keep the evicted placeholders of a scale-out from
# a new node, the room for the next API pods (#69).
room_affinity = pod["affinity"]
abort "headroom affinity #{room_affinity.inspect}" unless room_affinity == {"podAffinity" => {"preferredDuringSchedulingIgnoredDuringExecution" => [{"weight" => 100, "podAffinityTerm" => store_term}]}}
# Node spread (#69): a hard rule, or a preference only where the request
# alone keeps a full node within its CPU at the peak use of 700m a pod.
spread = load.call("api.yaml", "Deployment")[0]["spec"]["template"]["spec"]["topologySpreadConstraints"][0]["whenUnsatisfiable"]
abort "API spread #{spread.inspect}" unless %w[DoNotSchedule ScheduleAnyway].include?(spread)
abort "a soft API spread lets #{per_node} pods use #{per_node * 700}m of #{free}m" if spread == "ScheduleAnyway" && per_node * 700 > free
abort "headroom image" unless pod["containers"][0]["image"] == load.call("api.yaml", "Deployment")[0]["spec"]["template"]["spec"]["containers"][0]["image"]
config = load.call("config.yaml", "ConfigMap").find { |d| d["metadata"]["name"] == "backend-config" }
pool = config["data"]["DATABASE_POOL_MAX"]
abort "DATABASE_POOL_MAX #{pool.inspect}" unless pool.to_s =~ /\A[1-9][0-9]*\z/
pool = pool.to_i
connections = (max + 1) * pool + 2 * pool + 10 + 3
headroom = 10
limit = persistent["postgres_max_connections"]
abort "#{connections} PostgreSQL connections and #{headroom} for an operator, max_connections #{limit}" if connections + headroom > limit
ports = session["nat_min_ports_per_vm"]
abort "#{ports} NAT ports on #{nodes + 3} VMs exceed one address" if ports * (nodes + 3) > 64_512
abort "#{ports} NAT ports for #{peak_users} users" if ports < 2 * peak_users
puts "#{profile}: #{nodes} x #{type}, #{total_vcpu} vCPU at the peak, #{per_node} API pods a node, #{held} (#{slots.join(" + ")}) on #{nodes} nodes for #{max}, #{stores} to #{stores_max} storefront pods, #{connections} connections"
RUBY
}
# Each profile other than default has a variable file for the session and
# the persistent root, and a missing file stops the scripts instead of
# planning the default sizing.
for profile in "${SIZING_PROFILES[@]}"; do
  for root in "$SESSION_ROOT" "$PERSISTENT_ROOT"; do
    arg="$(SIZING="$profile" sizing_var_file "$root")" || fail "sizing profile $profile: no file for $(basename "$root")"
    [ "$profile" = default ] || [ "$arg" = "-var-file=$root/sizing/$profile.tfvars" ] || fail "sizing profile $profile: $arg"
  done
done
mkdir -p "$WORK/root"
if (SIZING=trial-max sizing_var_file "$WORK/root" >/dev/null 2>&1); then
  fail "sizing_var_file accepted a missing profile file"
fi
if (SIZING=nope sizing_var_file "$SESSION_ROOT" >/dev/null 2>&1); then
  fail "sizing_var_file accepted an unknown profile"
fi

for profile in "${SIZING_PROFILES[@]}"; do
  capacity "$profile" || fail "sizing profile $profile: API request, HPA, node pool, vCPU quota, connections or NAT ports"
done

# Node spread (#69): in the default profile the scheduler never puts two API
# pods more on one node than on another, counts only the pods of one
# ReplicaSet and skips the nodes that the pod cannot use because of a taint.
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
  abort "api" unless api["B2B_SERVER_NODE_OPTIONS"].split.values_at(0, -1) == ["--require=/app/src/preload/http-keep-alive.js", "--max-semi-space-size=64"] && File.file?(ARGV[2])
  store = env.call(ARGV[1], "Deployment")
  abort "storefront" unless store["KEEP_ALIVE_TIMEOUT"].to_i > 600_000' \
  "$WORK/api.yaml" "$WORK/storefront.yaml" "$INFRA_DIR/../apps/backend/src/preload/http-keep-alive.ts"; then
  fail "api.yaml or storefront.yaml: keep-alive timeouts"
fi

# Store admission (#275): the API preloads the module that runs a bounded
# number of Store API requests at once and drops the waiting ones that their
# client abandoned. A waiting request gets 503 well before the load
# balancer's 30 s, also when the manifest overrides the wait. The worker serves no Store API and does not preload it.
if ! ruby -ryaml -e '
  env = lambda { |file| YAML.load_stream(File.read(file)).compact.find { |d| d["kind"] == "Deployment" }["spec"]["template"]["spec"]["containers"][0]["env"].to_h { |e| [e["name"], e["value"]] } }
  api, worker = env.call(ARGV[0]), env.call(ARGV[1])
  preload = "--require=/app/src/preload/store-admission.js"
  abort "api" unless api["B2B_SERVER_NODE_OPTIONS"].split.include?(preload) && File.file?(ARGV[2])
  abort "worker" if worker["B2B_SERVER_NODE_OPTIONS"].split.include?(preload)
  code = File.read(ARGV[3])
  const = lambda { |name| (code[/export const #{name} = ([\d_]+)/, 1] or abort "no #{name}").delete("_").to_i }
  waits = [const.call("DEFAULT_QUEUE_TIMEOUT_MS"), const.call("MAX_QUEUE_TIMEOUT_MS")]
  waits << Integer(api["STORE_REQUEST_QUEUE_TIMEOUT_MS"], 10) if api.key?("STORE_REQUEST_QUEUE_TIMEOUT_MS")
  abort "queue timeout #{waits} ms" unless waits.all? { |wait| wait > 0 && wait <= 20_000 }' \
  "$WORK/api.yaml" "$WORK/worker.yaml" "$INFRA_DIR/../apps/backend/src/preload/store-admission.ts" \
  "$INFRA_DIR/../apps/backend/src/utils/store-admission.ts"; then
  fail "api.yaml or worker.yaml: store admission"
fi

# Probes (#248): readiness, liveness and the load balancer health check of the
# API ask the probe thread on port 9001, which answers however busy the main
# thread is and decides from the main-thread heartbeat (30 s for readiness,
# 120 s for liveness). The kubelet and the health check allow one lost probe
# only. The startup probe still asks Medusa on port 9000. The worker uses the
# same probe thread, and the health check reaches the probe port.
if ! ruby -ryaml -e '
  load = lambda { |f, kind| YAML.load_stream(File.read(f)).compact.select { |d| d["kind"] == kind } }
  code = File.read(ARGV[4])
  const = lambda { |name| (code[/export const #{name} = ([\d_]+)/, 1] or abort "no #{name}").delete("_").to_i }
  port = const.call("PROBE_PORT")
  ready_stall, live_stall = const.call("READY_MAX_STALL_MS") / 1000, const.call("LIVE_MAX_STALL_MS") / 1000
  abort "probe port #{port}" unless port == 9001
  abort "stall limits #{ready_stall} s, #{live_stall} s" unless ready_stall == 30 && live_stall == 120
  abort "no probes preload" unless File.file?(ARGV[5])
  ready = {"httpGet" => {"path" => "/ready", "port" => "probes"}, "periodSeconds" => 5, "timeoutSeconds" => 2, "failureThreshold" => 2}
  live = {"httpGet" => {"path" => "/live", "port" => "probes"}, "periodSeconds" => 10, "timeoutSeconds" => 2, "failureThreshold" => 3}
  {"api" => [ARGV[0], "http"], "worker" => [ARGV[1], "health"]}.each do |name, (file, main)|
    c = load.call(file, "Deployment")[0]["spec"]["template"]["spec"]["containers"][0]
    abort "#{name} probe port" unless c["ports"].include?({"name" => "probes", "containerPort" => port})
    abort "#{name} preload" unless c["env"].find { |e| e["name"] == "B2B_SERVER_NODE_OPTIONS" }["value"].split.include?("--require=/app/src/preload/probes.js")
    abort "#{name} sets NODE_OPTIONS for every process" if c["env"].any? { |e| e["name"] == "NODE_OPTIONS" }
    abort "#{name} command" unless c["command"] == ["/opt/b2b/entrypoint.sh"] && c["args"] == ["medusa", "start"]
    abort "#{name} readiness #{c["readinessProbe"]}" unless c["readinessProbe"] == ready
    abort "#{name} liveness #{c["livenessProbe"]}" unless c["livenessProbe"] == live
    abort "#{name} startup" unless c["startupProbe"] == {"httpGet" => {"path" => "/health", "port" => main}, "periodSeconds" => 5, "timeoutSeconds" => 3, "failureThreshold" => 36}
  end
  # A stalled pod leaves within 40 s of its last heartbeat; liveness acts later.
  leave = ready_stall + ready["periodSeconds"] * ready["failureThreshold"]
  restart = live_stall + live["periodSeconds"] * live["failureThreshold"]
  abort "readiness #{leave} s, liveness #{restart} s" unless leave <= 40 && restart > 2 * leave
  check = load.call(ARGV[2], "HealthCheckPolicy").find { |d| d["metadata"]["name"] == "api" }["spec"]["default"]
  abort "health check #{check}" unless check == {"checkIntervalSec" => 5, "timeoutSec" => 2, "healthyThreshold" => 1, "unhealthyThreshold" => 2,
    "config" => {"type" => "HTTP", "httpHealthCheck" => {"port" => port, "requestPath" => "/ready"}}}
  policy = load.call(ARGV[3], "NetworkPolicy").find { |d| d["metadata"]["name"] == "allow-api-ingress" }
  rule = {"from" => [{"ipBlock" => {"cidr" => "130.211.0.0/22"}}, {"ipBlock" => {"cidr" => "35.191.0.0/16"}}], "ports" => [{"protocol" => "TCP", "port" => port}]}
  abort "network policy" unless policy["spec"]["ingress"].include?(rule)' \
  "$WORK/api.yaml" "$WORK/worker.yaml" "$WORK/gateway.yaml" "$WORK/network-policies.yaml" \
  "$INFRA_DIR/../apps/backend/src/utils/probe-server.ts" "$INFRA_DIR/../apps/backend/src/preload/probes.ts"; then
  fail "api.yaml, worker.yaml, gateway.yaml or network-policies.yaml: probes"
fi

# An API pod keeps serving for 60 s after it starts to terminate, because the
# load balancer still sends requests to a detached pod (#323), and Medusa has
# 30 s after that to stop.
if ! ruby -ryaml -e '
  pod = YAML.load_stream(File.read(ARGV[0])).find { |d| d && d["kind"] == "Deployment" }["spec"]["template"]["spec"]
  api = pod["containers"].find { |c| c["name"] == "api" }
  abort "preStop #{api["lifecycle"]}" unless api["lifecycle"] == {"preStop" => {"sleep" => {"seconds" => 60}}}
  abort "grace #{pod["terminationGracePeriodSeconds"]}" unless pod["terminationGracePeriodSeconds"] == 90' \
  "$WORK/api.yaml"; then
  fail "api.yaml: shutdown delay"
fi

# An API pod on a node that has run for less than 300 s is not ready, because
# the load balancer cannot connect to some of its connections yet (#336). The
# worker serves no traffic and keeps the check off.
if ! ruby -ryaml -e '
  env = lambda do |file, name|
    pod = YAML.load_stream(File.read(file)).find { |d| d && d["kind"] == "Deployment" }["spec"]["template"]["spec"]
    pod["containers"].find { |c| c["name"] == name }["env"].find { |e| e["name"] == "B2B_READY_MIN_NODE_UPTIME_SECONDS" }
  end
  api = env.call(ARGV[0], "api")
  abort "api #{api.inspect}" unless api == {"name" => "B2B_READY_MIN_NODE_UPTIME_SECONDS", "value" => "300"}
  abort "worker" unless env.call(ARGV[1], "worker").nil?' \
  "$WORK/api.yaml" "$WORK/worker.yaml"; then
  fail "api.yaml or worker.yaml: new node readiness"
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
# The server preloads reach `medusa start` only, not `kubectl exec` commands
# (#248): a fake medusa prints the NODE_OPTIONS that it gets.
mkdir -p "$WORK/bin"
# shellcheck disable=SC2016 # the fake script expands it
printf '#!/bin/sh\nprintf %%s "$NODE_OPTIONS"\n' > "$WORK/bin/medusa"
chmod +x "$WORK/bin/medusa"
out="$(PATH="$WORK/bin:$PATH" B2B_SERVER_NODE_OPTIONS='--require=x.js' B2B_SECRETS='database-url=DATABASE_URL' \
  sh "$WORK/entrypoint-test.sh" medusa start)"
[ "$out" = '--require=x.js' ] || fail "entrypoint.sh did not set NODE_OPTIONS for medusa start: $out"
out="$(B2B_SERVER_NODE_OPTIONS='--require=x.js' B2B_SECRETS='database-url=DATABASE_URL' \
  sh "$WORK/entrypoint-test.sh" sh -c 'printf %s "${NODE_OPTIONS:-}"')"
[ -z "$out" ] || fail "entrypoint.sh set NODE_OPTIONS for another command: $out"
out="$(PATH="$WORK/bin:$PATH" B2B_SERVER_NODE_OPTIONS='--require=x.js' B2B_SECRETS='database-url=DATABASE_URL' \
  sh "$WORK/entrypoint-test.sh" medusa start --verbose)"
[ -z "$out" ] || fail "entrypoint.sh set NODE_OPTIONS for medusa start with other arguments: $out"
rm "$WORK/secrets/ca.crt"
B2B_SECRETS='database-url=DATABASE_URL' sh "$WORK/entrypoint-test.sh" true 2>/dev/null &&
  fail "entrypoint.sh ran without the CA certificate"

echo "manifest failures=$failures"
exit "$failures"
