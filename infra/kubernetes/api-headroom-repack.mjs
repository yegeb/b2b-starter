// Re-pack of the API headroom (#301), run by the CronJob of
// api-headroom-repack.yaml. deploy-release.sh puts this file in the
// ConfigMap api-headroom-repack, and the Job runs it with the node of the
// backend image. It uses only the Node.js standard library.
//
// After a load peak the placeholder pods of api-headroom.yaml come back on
// the first API slots that the scale-down frees. Those slots are often on
// a node without a storefront pod, and a node with three placeholders is far
// above the scale-down threshold of the cluster autoscaler, so the cluster
// keeps a third node at rest. This script evicts each placeholder that runs
// on a node without a storefront pod while a storefront node has room for
// it. The Deployment replaces the evicted pod at once, and the scheduler puts
// the new pod on a storefront node (the placeholders prefer one). The
// autoscaler then removes the emptied node and moves any API pod left on it.
//
// The script changes nothing while a pod of the release is pending (a
// scale-out, a rollout or a placeholder without a node), and it evicts no
// more placeholders than the storefront nodes have room for, so an evicted
// placeholder never waits for a new node.
import { readFileSync, realpathSync } from "node:fs"
import https from "node:https"
import { fileURLToPath } from "node:url"

export const NAMESPACE = "b2b"
const PART_OF = "app.kubernetes.io/part-of"
const COMPONENT = "app.kubernetes.io/component"
const RELEASE = "b2b-starter"
const PLACEHOLDER = "api-headroom"
const STOREFRONT = "storefront"
const SELF = "api-headroom-repack"
// A placeholder that started less than this long ago stays where it is, so
// a pod that the scheduler has just placed is not moved at once.
export const MIN_AGE_SECONDS = 120

const CPU_SUFFIX = { n: 1e-6, u: 1e-3, m: 1, "": 1000 }
const MEMORY_SUFFIX = {
  "": 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  P: 1e15,
  E: 1e18,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
  Pi: 2 ** 50,
  Ei: 2 ** 60,
}

function quantity(value, suffixes, what) {
  const match = /^([0-9.]+(?:[eE][-+]?[0-9]+)?)([a-zA-Z]*)$/.exec(String(value ?? "0"))
  if (!match || !(match[2] in suffixes)) {
    throw new Error(`unknown ${what} quantity: ${value}`)
  }
  return Number(match[1]) * suffixes[match[2]]
}

// cpu("800m") is 800 and cpu("1") is 1000: millicores.
export const cpu = (value) => quantity(value, CPU_SUFFIX, "CPU")
// memory("768Mi") is 805306368: bytes.
export const memory = (value) => quantity(value, MEMORY_SUFFIX, "memory")

function containerRequests(container) {
  const requests = container.resources?.requests ?? {}
  return { cpu: cpu(requests.cpu ?? 0), memory: memory(requests.memory ?? 0) }
}

const add = (a, b) => ({ cpu: a.cpu + b.cpu, memory: a.memory + b.memory })
const max = (a, b) => ({ cpu: Math.max(a.cpu, b.cpu), memory: Math.max(a.memory, b.memory) })

// The requests that the scheduler counts for a pod: its containers and
// sidecars, or its largest init container with the sidecars that start
// before it if that is more, and the pod overhead.
export function podRequests(pod) {
  const spec = pod.spec ?? {}
  let sidecars = { cpu: 0, memory: 0 }
  let init = { cpu: 0, memory: 0 }
  for (const container of spec.initContainers ?? []) {
    const requests = containerRequests(container)
    if (container.restartPolicy === "Always") {
      sidecars = add(sidecars, requests)
      init = max(init, sidecars)
    } else {
      init = max(init, add(sidecars, requests))
    }
  }
  let total = sidecars
  for (const container of spec.containers ?? []) {
    total = add(total, containerRequests(container))
  }
  total = max(total, init)
  const overhead = spec.overhead ?? {}
  return add(total, { cpu: cpu(overhead.cpu ?? 0), memory: memory(overhead.memory ?? 0) })
}

const labels = (pod) => pod.metadata?.labels ?? {}
const isRelease = (pod) => pod.metadata?.namespace === NAMESPACE && labels(pod)[PART_OF] === RELEASE
const component = (pod) => labels(pod)[COMPONENT]
const active = (pod) => !pod.metadata?.deletionTimestamp
const running = (pod) => active(pod) && pod.status?.phase === "Running" && Boolean(pod.spec?.nodeName)
// A pod holds its requests on its node until it has stopped, also while it
// terminates.
const holdsNode = (pod) => Boolean(pod.spec?.nodeName) && !["Succeeded", "Failed"].includes(pod.status?.phase)

// The cluster autoscaler marks a node that it plans to remove with a
// PreferNoSchedule taint, and a node that it drains with a NoSchedule taint.
const AUTOSCALER_TAINTS = ["DeletionCandidateOfClusterAutoscaler", "ToBeDeletedByClusterAutoscaler"]
const removing = (node) => (node.spec?.taints ?? []).some((taint) => AUTOSCALER_TAINTS.includes(taint.key))

// A node takes a placeholder only when it is schedulable, has no taint that
// keeps new pods away (the placeholders tolerate none) and the autoscaler
// does not remove it. The scheduler avoids a deletion candidate, so its room
// is not room: on 8 December 2026 a placeholder evicted for the room of a
// candidate went back to the node it had left.
function schedulable(node) {
  if (node.spec?.unschedulable || removing(node)) {
    return false
  }
  return !(node.spec?.taints ?? []).some((taint) => ["NoSchedule", "NoExecute"].includes(taint.effect))
}

// Placeholders that fit on the node next to the pods that hold it now.
function room(node, pods, request) {
  const allocatable = node.status?.allocatable ?? {}
  const held = pods.filter((pod) => pod.spec.nodeName === node.metadata.name && holdsNode(pod))
  const used = held.map(podRequests).reduce(add, { cpu: 0, memory: 0 })
  const free = {
    cpu: cpu(allocatable.cpu ?? 0) - used.cpu,
    memory: memory(allocatable.memory ?? 0) - used.memory,
    pods: Number(allocatable.pods ?? 0) - held.length,
  }
  const fits = [
    request.cpu > 0 ? Math.floor(free.cpu / request.cpu) : Infinity,
    request.memory > 0 ? Math.floor(free.memory / request.memory) : Infinity,
    free.pods,
  ]
  return Math.max(0, Math.min(...fits))
}

// plan(pods, nodes, now): the placeholders to evict, and why. pods lists the
// pods of every namespace and nodes every node, as the API returns them.
export function plan(pods, nodes, now = Date.now()) {
  const release = pods.filter(isRelease)
  const pending = release.filter((pod) => active(pod) && pod.status?.phase === "Pending" && component(pod) !== SELF)
  if (pending.length > 0) {
    const names = pending.map((pod) => pod.metadata.name).sort()
    return { evict: [], reason: `pods are pending, no change: ${names.join(", ")}` }
  }
  const storefrontNodes = new Set(
    release.filter((pod) => component(pod) === STOREFRONT && running(pod)).map((pod) => pod.spec.nodeName)
  )
  if (storefrontNodes.size === 0) {
    return { evict: [], reason: "no storefront pod runs, no change" }
  }
  // A placeholder on a node that the autoscaler removes leaves with the node.
  const leaving = new Set(nodes.filter(removing).map((node) => node.metadata.name))
  const misplaced = release.filter(
    (pod) =>
      component(pod) === PLACEHOLDER &&
      running(pod) &&
      !storefrontNodes.has(pod.spec.nodeName) &&
      !leaving.has(pod.spec.nodeName) &&
      (now - Date.parse(pod.status?.startTime ?? pod.metadata.creationTimestamp)) / 1000 >= MIN_AGE_SECONDS
  )
  if (misplaced.length === 0) {
    return { evict: [], reason: "every placeholder runs on a storefront node, on a node that the autoscaler removes, or started recently" }
  }
  const request = podRequests(misplaced[0])
  const slots = nodes
    .filter((node) => storefrontNodes.has(node.metadata.name) && schedulable(node))
    .map((node) => room(node, pods, request))
    .reduce((a, b) => a + b, 0)
  if (slots === 0) {
    return { evict: [], reason: `${misplaced.length} placeholders run on other nodes, and the storefront nodes have no room` }
  }
  // Empty the node with the most misplaced placeholders first, so that the
  // cluster autoscaler can remove whole nodes.
  const perNode = new Map()
  for (const pod of misplaced) {
    perNode.set(pod.spec.nodeName, [...(perNode.get(pod.spec.nodeName) ?? []), pod])
  }
  const ordered = [...perNode.entries()]
    .sort(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .flatMap(([, group]) => group.sort((x, y) => x.metadata.name.localeCompare(y.metadata.name)))
  const evict = ordered.slice(0, slots).map((pod) => ({ name: pod.metadata.name, node: pod.spec.nodeName }))
  return {
    evict,
    reason: `${misplaced.length} placeholders run on nodes without a storefront pod, and the storefront nodes have room for ${slots}`,
  }
}

const ACCOUNT = "/var/run/secrets/kubernetes.io/serviceaccount"

function request(method, path, body) {
  const options = {
    host: process.env.KUBERNETES_SERVICE_HOST,
    port: process.env.KUBERNETES_SERVICE_PORT,
    path,
    method,
    ca: readFileSync(`${ACCOUNT}/ca.crt`),
    headers: {
      authorization: `Bearer ${readFileSync(`${ACCOUNT}/token`, "utf8").trim()}`,
      accept: "application/json",
      ...(body ? { "content-type": "application/json" } : {}),
    },
    timeout: 20_000,
  }
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let text = ""
      res.setEncoding("utf8")
      res.on("data", (chunk) => (text += chunk))
      res.on("end", () => resolve({ status: res.statusCode, text }))
    })
    req.on("timeout", () => req.destroy(new Error(`${method} ${path} timed out`)))
    req.on("error", reject)
    req.end(body ? JSON.stringify(body) : undefined)
  })
}

async function list(path) {
  const res = await request("GET", path)
  if (res.status !== 200) {
    throw new Error(`GET ${path}: HTTP ${res.status} ${res.text.slice(0, 300)}`)
  }
  return JSON.parse(res.text).items
}

const log = (fields) => console.log(JSON.stringify({ time: new Date().toISOString(), ...fields }))

async function main() {
  const [pods, nodes] = await Promise.all([list("/api/v1/pods"), list("/api/v1/nodes")])
  const { evict, reason } = plan(pods, nodes)
  log({ decision: evict.length > 0 ? "evict" : "keep", reason, evict })
  let failed = 0
  for (const pod of evict) {
    const path = `/api/v1/namespaces/${NAMESPACE}/pods/${pod.name}/eviction`
    const res = await request("POST", path, {
      apiVersion: "policy/v1",
      kind: "Eviction",
      metadata: { name: pod.name, namespace: NAMESPACE },
    })
    // 404: the pod is already gone. 429: a disruption budget refuses it now.
    const outcome = res.status === 201 ? "evicted" : res.status === 404 ? "gone" : res.status === 429 ? "refused" : "failed"
    if (outcome === "failed") {
      failed += 1
    }
    log({ pod: pod.name, node: pod.node, outcome, status: res.status })
  }
  return failed === 0 ? 0 : 1
}

// Run only as the main script, not when a test imports the module. The
// ConfigMap volume links the file name to a versioned directory, and Node
// resolves that link for the main script, so compare the resolved paths.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      log({ decision: "error", error: String(error?.message ?? error) })
      process.exit(1)
    }
  )
}
