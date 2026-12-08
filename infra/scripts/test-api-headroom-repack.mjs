// Tests of the headroom re-pack decision (#301), infra/kubernetes/api-headroom-repack.mjs.
// check-static.sh runs them with `node --test`. The layouts use the
// requests measured on the trial-max cluster: 3920m and 13591624Ki
// allocatable on a t2d-standard-4 node, 613m of system pods on each node
// and 206m of the cluster's single system pods on one.
import assert from "node:assert/strict"
import { test } from "node:test"

import { cpu, memory, MIN_AGE_SECONDS, plan, podRequests } from "../kubernetes/api-headroom-repack.mjs"

const NOW = Date.parse("2026-12-07T12:00:00Z")
const OLD = new Date(NOW - 3600 * 1000).toISOString()

function node(name, { taints, unschedulable } = {}) {
  return {
    metadata: { name },
    spec: { ...(taints ? { taints } : {}), ...(unschedulable ? { unschedulable } : {}) },
    status: { allocatable: { cpu: "3920m", memory: "13591624Ki", pods: "110" } },
  }
}

let serial = 0
function pod(component, nodeName, { cpu: request, memory: mem, namespace = "b2b", phase = "Running", started = OLD, deleting, labels } = {}) {
  serial += 1
  return {
    metadata: {
      name: `${component}-${serial}`,
      namespace,
      creationTimestamp: started,
      labels: labels ?? { "app.kubernetes.io/part-of": "b2b-starter", "app.kubernetes.io/component": component },
      ...(deleting ? { deletionTimestamp: OLD } : {}),
    },
    spec: {
      ...(nodeName ? { nodeName } : {}),
      containers: [{ name: "c", resources: { requests: { cpu: request, memory: mem } } }],
    },
    status: { phase, ...(phase === "Pending" ? {} : { startTime: started }) },
  }
}

const api = (n, options) => pod("api", n, { cpu: "800m", memory: "768Mi", ...options })
const placeholder = (n, options) => pod("api-headroom", n, { cpu: "800m", memory: "768Mi", ...options })
const storefront = (n) => pod("storefront", n, { cpu: "500m", memory: "512Mi" })
const worker = (n) => pod("worker", n, { cpu: "200m", memory: "512Mi" })
const system = (n) => pod("system", n, { cpu: "613m", memory: "1Gi", namespace: "kube-system", labels: {} })
const singles = (n) => pod("singles", n, { cpu: "206m", memory: "300Mi", namespace: "kube-system", labels: {} })

const names = (result) => result.evict.map((p) => p.name)

test("the layout of 6 December: the three placeholders leave the third node", () => {
  const ph = [placeholder("n3"), placeholder("n3"), placeholder("n3")]
  const pods = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"),
    system("n2"), storefront("n2"), worker("n2"), api("n2"),
    system("n3"), api("n3"), ...ph,
  ]
  const result = plan(pods, [node("n1"), node("n2"), node("n3")], NOW)
  assert.deepEqual(names(result).sort(), ph.map((p) => p.metadata.name).sort())
  assert.ok(result.evict.every((p) => p.node === "n3"))
  assert.match(result.reason, /room for 4/)
})

test("a node of placeholders only, after the API pods of the peak left", () => {
  const ph = [placeholder("n5"), placeholder("n5"), placeholder("n5")]
  const pods = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"), api("n1"), api("n1"),
    system("n2"), storefront("n2"), worker("n2"),
    system("n5"), ...ph,
  ]
  const result = plan(pods, [node("n1"), node("n2"), node("n5")], NOW)
  assert.equal(result.evict.length, 3)
})

test("the resting layout of two nodes stays as it is", () => {
  const pods = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"), placeholder("n1"), placeholder("n1"), worker("n1"),
    system("n2"), storefront("n2"), api("n2"), api("n2"), placeholder("n2"),
  ]
  const result = plan(pods, [node("n1"), node("n2")], NOW)
  assert.deepEqual(result.evict, [])
  assert.match(result.reason, /every placeholder runs on a storefront node/)
})

test("a pending pod of the release stops every change", () => {
  for (const pending of [api(undefined, { phase: "Pending" }), placeholder(undefined, { phase: "Pending" })]) {
    const pods = [
      system("n1"), storefront("n1"), system("n2"), storefront("n2"),
      system("n3"), placeholder("n3"), pending,
    ]
    const result = plan(pods, [node("n1"), node("n2"), node("n3")], NOW)
    assert.deepEqual(result.evict, [])
    assert.match(result.reason, new RegExp(`pending.*${pending.metadata.name}`))
  }
})

test("a pending re-pack pod, a pending pod of another namespace and a pending pod that terminates do not stop it", () => {
  const pods = [
    system("n1"), storefront("n1"), system("n2"), storefront("n2"),
    system("n3"), placeholder("n3"),
    pod("api-headroom-repack", undefined, { cpu: "10m", memory: "64Mi", phase: "Pending" }),
    pod("api", undefined, { cpu: "800m", memory: "768Mi", phase: "Pending", namespace: "other" }),
    api(undefined, { phase: "Pending", deleting: true }),
  ]
  assert.equal(plan(pods, [node("n1"), node("n2"), node("n3")], NOW).evict.length, 1)
})

test("full storefront nodes at the peak: the placeholders keep their room on the new node", () => {
  const pods = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"), api("n1"), api("n1"),
    system("n2"), storefront("n2"), worker("n2"), api("n2"), api("n2"), api("n2"),
    system("n3"), api("n3"), placeholder("n3"), placeholder("n3"), placeholder("n3"),
  ]
  const result = plan(pods, [node("n1"), node("n2"), node("n3")], NOW)
  assert.deepEqual(result.evict, [])
  assert.match(result.reason, /no room/)
})

test("room for one: the node with the most misplaced placeholders goes first", () => {
  const pods = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"), api("n1"),
    system("n2"), storefront("n2"), worker("n2"), api("n2"), api("n2"), api("n2"),
    system("n3"), placeholder("n3"),
    system("n4"), placeholder("n4"), placeholder("n4"),
  ]
  const result = plan(pods, [node("n1"), node("n2"), node("n3"), node("n4")], NOW)
  assert.equal(result.evict.length, 1)
  assert.equal(result.evict[0].node, "n4")
})

test("a placeholder that started recently stays", () => {
  const young = new Date(NOW - (MIN_AGE_SECONDS - 10) * 1000).toISOString()
  const pods = [
    system("n1"), storefront("n1"), system("n2"), storefront("n2"),
    system("n3"), placeholder("n3", { started: young }),
  ]
  assert.deepEqual(plan(pods, [node("n1"), node("n2"), node("n3")], NOW).evict, [])
})

test("a tainted or cordoned storefront node gives no room", () => {
  const pods = [
    system("n1"), storefront("n1"), system("n2"), storefront("n2"),
    system("n3"), placeholder("n3"),
  ]
  const nodes = [
    node("n1", { taints: [{ key: "ToBeDeletedByClusterAutoscaler", effect: "NoSchedule" }] }),
    node("n2", { unschedulable: true }),
    node("n3"),
  ]
  assert.deepEqual(plan(pods, nodes, NOW).evict, [])
  const preferOnly = [node("n1", { taints: [{ key: "x", effect: "PreferNoSchedule" }] }), node("n2", { unschedulable: true }), node("n3")]
  assert.equal(plan(pods, preferOnly, NOW).evict.length, 1)
})

test("the layout of 8 December: a storefront node that the autoscaler plans to remove gives no room", () => {
  const candidate = { taints: [{ key: "DeletionCandidateOfClusterAutoscaler", value: "1796703252", effect: "PreferNoSchedule" }] }
  const ph = [placeholder("vbkx"), placeholder("vbkx")]
  const pods = [
    system("8jkt"), singles("8jkt"), api("8jkt"), placeholder("8jkt"), storefront("8jkt"),
    system("nmw6"), api("nmw6"), storefront("nmw6"), worker("nmw6"),
    system("vbkx"), api("vbkx"), ...ph,
  ]
  const result = plan(pods, [node("8jkt"), node("nmw6", candidate), node("vbkx")], NOW)
  assert.deepEqual(names(result), [ph[0].metadata.name])
  assert.match(result.reason, /room for 1/)
})

test("a placeholder on a node that the autoscaler removes stays", () => {
  const pods = [system("n1"), storefront("n1"), system("n2"), placeholder("n2")]
  for (const taint of [
    { key: "DeletionCandidateOfClusterAutoscaler", effect: "PreferNoSchedule" },
    { key: "ToBeDeletedByClusterAutoscaler", effect: "NoSchedule" },
  ]) {
    const result = plan(pods, [node("n1"), node("n2", { taints: [taint] })], NOW)
    assert.deepEqual(result.evict, [])
    assert.match(result.reason, /a node that the autoscaler removes/)
  }
})

test("a terminating pod still holds its room, and a finished pod does not", () => {
  const base = [
    system("n1"), singles("n1"), storefront("n1"), api("n1"), api("n1"),
    system("n2"), storefront("n2"), worker("n2"), api("n2"), api("n2"), api("n2"),
    system("n3"), placeholder("n3"),
  ]
  const nodes = [node("n1"), node("n2"), node("n3")]
  assert.equal(plan([...base, api("n1", { deleting: true })], nodes, NOW).evict.length, 0)
  assert.equal(plan([...base, api("n1", { phase: "Succeeded" })], nodes, NOW).evict.length, 1)
})

test("memory limits the room as CPU does", () => {
  const pods = [
    system("n1"), storefront("n1"), pod("big", "n1", { cpu: "100m", memory: "11Gi", namespace: "kube-system", labels: {} }),
    system("n2"), storefront("n2"), worker("n2"), api("n2"), api("n2"), api("n2"),
    system("n3"), placeholder("n3"),
  ]
  assert.deepEqual(plan(pods, [node("n1"), node("n2"), node("n3")], NOW).evict, [])
})

test("without a running storefront pod nothing moves", () => {
  const pods = [system("n1"), api("n1"), system("n2"), placeholder("n2")]
  assert.match(plan(pods, [node("n1"), node("n2")], NOW).reason, /no storefront pod/)
})

test("quantities and pod requests follow the Kubernetes rules", () => {
  assert.equal(cpu("800m"), 800)
  assert.equal(cpu("1"), 1000)
  assert.equal(cpu("0.5"), 500)
  assert.equal(cpu("250000u"), 250)
  assert.equal(memory("768Mi"), 768 * 2 ** 20)
  assert.equal(memory("13591624Ki"), 13591624 * 1024)
  assert.equal(memory("1G"), 1e9)
  assert.equal(memory("1e3"), 1000)
  assert.throws(() => cpu("1x"), /unknown CPU quantity/)
  const requests = (c, m) => ({ resources: { requests: { cpu: c, memory: m } } })
  const spec = {
    initContainers: [
      { name: "sidecar", restartPolicy: "Always", ...requests("100m", "100Mi") },
      { name: "setup", ...requests("2", "64Mi") },
    ],
    containers: [{ name: "a", ...requests("300m", "200Mi") }, { name: "b", resources: {} }],
    overhead: { cpu: "10m", memory: "1Mi" },
  }
  // CPU: the init container with the sidecar (2100m) is above the
  // containers with the sidecar (400m). Memory: the containers with the
  // sidecar (300Mi) are above the init container with it (164Mi).
  assert.deepEqual(podRequests({ spec }), { cpu: 2110, memory: 301 * 2 ** 20 })
})
