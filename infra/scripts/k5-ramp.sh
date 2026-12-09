#!/usr/bin/env bash
# Controlled load ramp on the API and a record of how it scales (K5). Run it
# in a running session after deploy-release.sh, once with the HPA and once
# with B2B_API_SCALING=fixed, to compare them.
#
# 1. Check that the metrics API is available, that the metrics server reports
#    the API pods and, with the HPA, that the HPA reads their CPU use.
# 2. Send Store API requests through the public URL with a stepped number of
#    parallel clients (K5_STEPS, default "2 4 8 16", K5_STEP_SECONDS each,
#    default 180). The publishable key comes from the database through the API
#    pod; it is a browser value.
# 3. Every 15 s, record the HPA's current and desired replicas and CPU use,
#    the ready API replicas, the Pending pods and the nodes in samples.csv.
# 4. After the load, keep sampling until the API is back at its baseline
#    replica count (the HPA minimum, or the fixed count) and node count, or
#    K5_SETTLE_SECONDS pass (default 1500).
#
# Before step 1 it waits, for at most K5_SETTLE_SECONDS, until the cluster is
# at that baseline, so that a run right after another one or after a switch
# of the scaling mode starts from the same state. The baseline node count is
# one, or two for three or four fixed API pods: K2 leaves 1105m CPU per node
# for workloads, and three 300m API pods, the storefront and the worker
# request 1350m. A node pool with a higher minimum rests on that minimum: the
# trial-max pool keeps its six nodes (#341). K5_BASELINE_NODES overrides it.
#
# The record goes to k5-ramp-<time> in the session record directory: the
# samples, the HPA description at the peak and at the end, the request
# results per step and summary.txt. It exits nonzero when a check fails or the
# cluster does not return to the baseline.
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=b2b
ORIGIN="${B2B_PUBLIC_ORIGIN:-https://b2b-starter-48a.site}"
STEPS="${K5_STEPS:-2 4 8 16}"
STEP_SECONDS="${K5_STEP_SECONDS:-180}"
SETTLE_SECONDS="${K5_SETTLE_SECONDS:-1500}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
RECORD="$LOG_DIR/k5-ramp-$STAMP"
mkdir -p "$RECORD"
exec > >(tee "$RECORD/output.txt") 2>&1
failures=0
pass() { printf 'PASS %s\n' "$*"; }
fail() { printf 'FAIL %s\n' "$*"; failures=$((failures + 1)); }
expect() { if "${@:2}"; then pass "$1"; else fail "$1"; fi; }

[ "${B2B_SKIP_CREDENTIALS:-}" = 1 ] || kube_credentials
k() { kubectl -n "$NS" "$@"; }
SAMPLER_PID=""
LOAD_PID=""
# shellcheck disable=SC2329 # called by the EXIT trap
cleanup() {
  [ -z "$LOAD_PID" ] || kill "$LOAD_PID" 2>/dev/null || true
  [ -z "$SAMPLER_PID" ] || kill "$SAMPLER_PID" 2>/dev/null || true
}
trap cleanup EXIT

if k get horizontalpodautoscaler api >/dev/null 2>&1; then
  MODE=hpa
  BASELINE="$(k get horizontalpodautoscaler api -o jsonpath='{.spec.minReplicas}')"
  # The maximum of the sizing profile that the release applied (#69).
  HPA_MAX="$(k get horizontalpodautoscaler api -o jsonpath='{.spec.maxReplicas}')"
else
  MODE=fixed
  BASELINE="$(k get deployment api -o jsonpath='{.spec.replicas}')"
fi
if [ -n "${K5_BASELINE_NODES:-}" ]; then
  if ! [[ "$K5_BASELINE_NODES" =~ ^[1-9][0-9]?$ ]]; then
    echo "K5_BASELINE_NODES must be a node count from 1 to 99. Got: $K5_BASELINE_NODES" >&2
    exit 2
  fi
  BASELINE_NODES="$K5_BASELINE_NODES"
else
  if [ "$BASELINE" -le 2 ]; then
    BASELINE_NODES=1
  else
    BASELINE_NODES=2
  fi
  # The sum of the node pool minimums from the cluster autoscaler status, as
  # in loadtest/b2b_load/preflight.py; 0 when the status cannot be read.
  POOL_MIN="$(kubectl -n kube-system get configmap cluster-autoscaler-status -o jsonpath='{.data.status}' 2>/dev/null | awk '/^ *minSize:/ { sum += $2 } END { print sum + 0 }' || true)"
  if [ "${POOL_MIN:-0}" -gt "$BASELINE_NODES" ]; then
    BASELINE_NODES="$POOL_MIN"
  fi
fi
echo "mode=$MODE baseline_api_replicas=$BASELINE baseline_nodes=$BASELINE_NODES steps=$STEPS step_seconds=$STEP_SECONDS"

# Waits, for at most K5_SETTLE_SECONDS, until the API runs its baseline replica
# count, all ready, on the baseline node count. Returns nonzero on timeout.
at_baseline() {
  local ready replicas nodes deadline
  deadline=$(($(date +%s) + SETTLE_SECONDS))
  while [ "$(date +%s)" -lt "$deadline" ]; do
    # A failed read leaves a value empty and the loop tries again.
    ready="$(k get deployment api -o jsonpath='{.status.readyReplicas}' 2>/dev/null || true)"
    replicas="$(k get deployment api -o jsonpath='{.spec.replicas}' 2>/dev/null || true)"
    nodes="$(kubectl get nodes --no-headers 2>/dev/null | wc -l | tr -d ' ' || true)"
    if [ "$replicas" = "$BASELINE" ] && [ "${ready:-0}" = "$BASELINE" ] && [ "$nodes" = "$BASELINE_NODES" ]; then
      return 0
    fi
    sleep 30
  done
  return 1
}

echo "== Baseline"
if at_baseline; then
  pass "the API starts at $BASELINE replicas on $BASELINE_NODES node(s)"
else
  fail "the API did not reach $BASELINE replicas on $BASELINE_NODES node(s) before the load"
  exit 1
fi

echo "== Metrics"
available="$(kubectl get apiservice v1beta1.metrics.k8s.io -o jsonpath='{.status.conditions[?(@.type=="Available")].status}')"
expect "the metrics API is available (got ${available:-none})" test "$available" = True
expect "the metrics server reports the API pods" k top pods -l app.kubernetes.io/component=api
if [ "$MODE" = hpa ]; then
  active="$(k get horizontalpodautoscaler api -o jsonpath='{.status.conditions[?(@.type=="ScalingActive")].status}')"
  expect "the HPA reads the API CPU use (ScalingActive=${active:-none})" test "$active" = True
fi
k describe horizontalpodautoscaler api > "$RECORD/hpa-before.txt" 2>&1 || true

# The publishable key of the sales channel. JavaScript, not shell code.
# shellcheck disable=SC2016
PK="$(k exec deployment/api -- /opt/b2b/entrypoint.sh node -e 'const { Client } = require("pg");
const tls = require("tls"), fs = require("fs");
const host = new URL(process.env.DATABASE_URL).hostname;
const c = new Client({ connectionString: process.env.DATABASE_URL, ssl: { ca: fs.readFileSync(process.env.DATABASE_CA_CERT_FILE, "utf8"),
  rejectUnauthorized: true, checkServerIdentity: (_n, cert) => tls.checkServerIdentity(host, cert) } });
(async () => { await c.connect();
  const r = await c.query("select token from api_key where type = $1 and revoked_at is null and deleted_at is null order by created_at limit 1", ["publishable"]);
  console.log(r.rows[0] ? r.rows[0].token : ""); await c.end(); })().catch((e) => { console.error(e.message); process.exit(1); });')"
expect "the sales channel has a publishable key" test -n "$PK"
[ "$failures" -eq 0 ] || { echo "failures=$failures"; exit "$failures"; }

# sample: one CSV line of the scaling state. A failed read skips the line, and
# the gap check below fails the run when samples are missing for too long.
# The Pending pods are those of all namespaces: a new node starts with its
# DaemonSet pods Pending.
sample() {
  local hpa ready pending nodes
  hpa="$(k get horizontalpodautoscaler api -o jsonpath='{.status.currentReplicas},{.status.desiredReplicas},{.status.currentMetrics[0].resource.current.averageUtilization}' 2>/dev/null || echo ",,")"
  ready="$(k get deployment api -o jsonpath='{.status.readyReplicas}')" || return 1
  pending="$(kubectl get pods -A --field-selector=status.phase=Pending --no-headers | wc -l | tr -d ' ')" || return 1
  nodes="$(kubectl get nodes --no-headers | wc -l | tr -d ' ')" || return 1
  echo "$(now),$hpa,${ready:-0},$pending,$nodes"
}
echo "time,hpa_current,hpa_desired,cpu_utilization_percent,api_ready,pending_pods_all_namespaces,nodes" > "$RECORD/samples.csv"
( while true; do line="$(sample 2>/dev/null)" && echo "$line" >> "$RECORD/samples.csv"; sleep 15; done ) &
SAMPLER_PID=$!

echo "== Load"
# A Node.js client: <clients> parallel loops of GET /store/products for the
# given seconds. It prints the request count, the count of failed or non-2xx
# requests with their HTTP status or error code, and the 50th and 95th
# latency percentiles in ms.
# The publishable key comes from the environment, not the command line.
LOAD='const [origin, clients, seconds] = process.argv.slice(1), pk = process.env.K5_PK;
const end = Date.now() + seconds * 1000, times = [], kinds = {}; let errors = 0;
const failed = (kind) => { errors++; kinds[kind] = (kinds[kind] || 0) + 1; };
const loop = async () => { while (Date.now() < end) { const t = Date.now();
  try { const r = await fetch(origin + "/store/products?limit=12", { headers: { "x-publishable-api-key": pk } });
    await r.arrayBuffer(); if (!r.ok) failed(String(r.status)); }
  catch (e) { failed(e.cause?.code || e.name); } times.push(Date.now() - t); } };
Promise.all(Array.from({ length: +clients }, loop)).then(() => { times.sort((a, b) => a - b);
  const p = (q) => times[Math.min(times.length - 1, Math.floor(q * times.length))] || 0;
  console.log(JSON.stringify({ clients: +clients, requests: times.length, errors, error_kinds: kinds, p50_ms: p(0.5), p95_ms: p(0.95) })); });'
LOAD_START="$(now)"
START_REPLICAS="$(k get deployment api -o jsonpath='{.status.readyReplicas}' 2>/dev/null || true)"
echo "api_ready_at_load_start=$START_REPLICAS"
for clients in $STEPS; do
  echo "$(now) step: $clients clients for $STEP_SECONDS s"
  # node writes the file itself, so LOAD_PID is the load generator and the
  # EXIT trap stops it.
  K5_PK="$PK" node -e "$LOAD" "$ORIGIN" "$clients" "$STEP_SECONDS" >> "$RECORD/load.jsonl" &
  LOAD_PID=$!
  wait "$LOAD_PID"
  LOAD_PID=""
  tail -1 "$RECORD/load.jsonl"
  tail -1 "$RECORD/samples.csv"
done
LOAD_END="$(now)"
k describe horizontalpodautoscaler api > "$RECORD/hpa-peak.txt" 2>&1 || true
kubectl get pods -A --field-selector=status.phase=Pending -o wide > "$RECORD/pending-at-peak.txt" 2>&1 || true
k get events --sort-by=.lastTimestamp > "$RECORD/events-at-peak.txt" 2>&1 || true

echo "== Return to the baseline"
settled=0
if at_baseline; then settled=1; fi
SETTLED_AT="$(now)"
kill "$SAMPLER_PID" 2>/dev/null || true
wait "$SAMPLER_PID" 2>/dev/null || true
SAMPLER_PID=""
line="$(sample 2>/dev/null)" && echo "$line" >> "$RECORD/samples.csv" || true
k describe horizontalpodautoscaler api > "$RECORD/hpa-after.txt" 2>&1 || true
expect "the API is back at $BASELINE replicas on $BASELINE_NODES node(s)" test "$settled" = 1

# Peaks during the load only, from LOAD_START to the end of the settle wait.
during() { awk -F, -v s="$LOAD_START" 'NR > 1 && $1 >= s' "$RECORD/samples.csv"; }
peak_replicas="$(during | cut -d, -f5 | sort -n | tail -1)"
# The largest gap, in seconds, between the samples from the load start to the
# end of the settle wait, with those two times as end points: a sampler that
# wrote nothing gives the whole interval.
max_gap="$(node -e 'const [file, start, end] = process.argv.slice(1);
const t = require("fs").readFileSync(file, "utf8").trim().split("\n").slice(1).map((l) => Date.parse(l.split(",")[0]))
  .filter((x) => x >= Date.parse(start) && x <= Date.parse(end));
const p = [Date.parse(start), ...t, Date.parse(end)];
let g = 0; for (let i = 1; i < p.length; i++) g = Math.max(g, (p[i] - p[i - 1]) / 1000); console.log(Math.round(g));' "$RECORD/samples.csv" "$LOAD_START" "$SETTLED_AT")"
expect "no gap between samples is longer than 60 s (largest $max_gap s)" test "$max_gap" -le 60
peak_nodes="$(during | cut -d, -f7 | sort -n | tail -1)"
peak_pending="$(during | cut -d, -f6 | sort -n | tail -1)"
if [ "$MODE" = hpa ]; then
  expect "the HPA scaled the API out (from $START_REPLICAS to a peak of $peak_replicas ready replicas)" test "${peak_replicas:-0}" -gt "${START_REPLICAS:-0}"
  expect "the HPA stayed within its maximum of $HPA_MAX" test "${peak_replicas:-0}" -le "$HPA_MAX"
fi
{
  echo "mode=$MODE"
  echo "baseline_api_replicas=$BASELINE"
  echo "baseline_nodes=$BASELINE_NODES"
  echo "api_ready_at_load_start=$START_REPLICAS"
  echo "load_started=$LOAD_START"
  echo "load_ended=$LOAD_END"
  echo "settled=$settled at $SETTLED_AT"
  echo "peak_api_ready=$peak_replicas"
  echo "peak_nodes=$peak_nodes"
  echo "peak_pending_pods_all_namespaces=$peak_pending"
  echo "largest_sample_gap_seconds=$max_gap"
  echo "failures=$failures"
} | tee "$RECORD/summary.txt"
exit "$failures"
