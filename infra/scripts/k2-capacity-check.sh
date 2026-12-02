#!/usr/bin/env bash
# K2 capacity check. It needs a running session.
#
# Pause containers stand in for the workloads with the K2 request budget:
#   storefront 250m / 512Mi, API 300m / 768Mi, worker 200m / 512Mi,
#   migration Job 200m / 512Mi.
# The check runs the release order on one node: baseline, then the migration
# Job, then one API rollout surge. Then it scales the API placeholder until the
# cluster autoscaler adds the second node, and one replica more, which must
# stay Pending because the node pool stops at two nodes. At the end it deletes
# the placeholders, and the autoscaler removes the second node again.
#
# Usage: k2-capacity-check.sh [peak API replicas, default 5, the measured peak]
set -euo pipefail
# shellcheck source=lib.sh source-path=SCRIPTDIR
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

NS=k2-capacity
PEAK="${1:-5}"
PAUSE=registry.k8s.io/pause:3.10

gcloud container clusters get-credentials "$CLUSTER" --zone="$ZONE" --project="$PROJECT" >/dev/null 2>&1
kubectl delete namespace "$NS" --ignore-not-found --wait=true >/dev/null
kubectl create namespace "$NS" >/dev/null
trap 'kubectl delete namespace "$NS" --wait=false >/dev/null 2>&1 || true' EXIT

deploy() {
  # deploy <name> <cpu> <memory> <replicas>
  kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: apps/v1
kind: Deployment
metadata:
  name: $1
spec:
  replicas: $4
  strategy:
    rollingUpdate: { maxSurge: 1, maxUnavailable: 0 }
  selector: { matchLabels: { app: $1 } }
  template:
    metadata: { labels: { app: $1 } }
    spec:
      terminationGracePeriodSeconds: 0
      containers:
        - name: c
          image: $PAUSE
          resources:
            requests: { cpu: $2, memory: $3 }
EOF
}

state() {
  say "$1"
  kubectl get nodes --no-headers | awk '{print "  node", $1, $2}'
  kubectl -n "$NS" get pods -o wide --no-headers | awk '{printf "  %-40s %-8s %s\n", $1, $3, $7}'
  kubectl describe nodes | awk '/^Name:/{n=$2} /^  cpu /{print "  requests", n, "cpu", $2, $3} /^  memory /{print "  requests", n, "memory", $2, $3}'
}

say "baseline: storefront, API and worker, one replica each"
deploy store 250m 512Mi 1
deploy api 300m 768Mi 1
deploy worker 200m 512Mi 1
for d in store api worker; do kubectl -n "$NS" rollout status "deploy/$d" --timeout=5m >/dev/null; done
state "baseline scheduled"

say "migration Job beside the baseline"
kubectl -n "$NS" apply -f - >/dev/null <<EOF
apiVersion: batch/v1
kind: Job
metadata:
  name: migrate
spec:
  backoffLimit: 0
  template:
    spec:
      restartPolicy: Never
      containers:
        - name: c
          image: $PAUSE
          resources:
            requests: { cpu: 200m, memory: 512Mi }
EOF
kubectl -n "$NS" wait --for=jsonpath='{.status.phase}'=Running pod -l job-name=migrate --timeout=5m >/dev/null
state "migration Job running on the baseline node"
kubectl -n "$NS" delete job migrate --wait=true >/dev/null

say "API rollout surge (maxSurge 1, maxUnavailable 0)"
kubectl -n "$NS" patch deploy api -p '{"spec":{"template":{"metadata":{"annotations":{"k2/rev":"2"}}}}}' >/dev/null
kubectl -n "$NS" rollout status deploy/api --timeout=5m >/dev/null
state "API rollout finished without a second node"

say "peak: $PEAK API replicas"
deploy api 300m 768Mi "$PEAK"
kubectl -n "$NS" rollout status deploy/api --timeout=15m >/dev/null
state "peak scheduled"

say "one replica above the peak must stay Pending at two nodes"
deploy api 300m 768Mi "$((PEAK + 1))"
sleep 120
state "above the peak"
pending=$(kubectl -n "$NS" get pods --field-selector=status.phase=Pending --no-headers | wc -l | tr -d ' ')
nodes=$(kubectl get nodes --no-headers | wc -l | tr -d ' ')
say "nodes=$nodes pending=$pending"
kubectl -n "$NS" get events --field-selector=reason=NotTriggerScaleUp -o custom-columns=MESSAGE:.message --no-headers | tail -1 | sed 's/^/  /'
