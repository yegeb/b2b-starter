import { readFileSync } from "node:fs"
import http from "node:http"
import { Worker, isMainThread, workerData } from "node:worker_threads"

/**
 * Kubernetes and load balancer probes that a busy API pod still answers (#248).
 *
 * Medusa answers `GET /health` on the main event loop, after every Express
 * middleware. Under overload the loop runs request work for seconds at a
 * time, so the probe waits behind it. On 5 December 2026 two busy API pods
 * timed out on readiness (3 s) and on liveness (5 s) for more than a minute
 * at 100 users. Kubernetes removed them from the Service while the traffic
 * was highest, and moved their load to the remaining pods.
 *
 * This module answers the probes on a separate port from a worker thread,
 * which has its own event loop. The main thread writes a heartbeat to shared
 * memory once per second. The probes report the age of that heartbeat:
 *
 * | Path     | HTTP 200 when                                               |
 * | -------- | ----------------------------------------------------------- |
 * | `/ready` | the HTTP server listens, the heartbeat is at most 30 s old and the node is old enough |
 * | `/live`  | the heartbeat is at most 120 s old                          |
 *
 * A busy main thread still runs its timers between requests, so the heartbeat
 * stays fresh and the pod stays in the load balancer. Only a main thread that
 * runs no timer for 30 s leaves the load balancer, and only one that runs no
 * timer for 120 s is restarted. The probes make no database or Redis call:
 * every pod shares those, so a failed dependency would remove every pod at
 * once and turn a partial failure into a full outage. Medusa connects to
 * PostgreSQL and Redis before its HTTP server listens, so `/ready` also
 * means that startup is complete.
 *
 * Kubernetes removes a terminating pod from the Service and the load balancer
 * itself, so the probes do not track the shutdown.
 *
 * `B2B_READY_MIN_NODE_UPTIME_SECONDS` keeps `/ready` failing until the node has
 * run that long (#336). For the first minutes of a new node, the load balancer
 * cannot connect to its pods on some connections, although its health check
 * passes: in the scale-ups of 7 and 8 December, 234 of the 240 connection
 * timeouts to serving pods went to pods on nodes less than 300 s old, while
 * these pods answered every other request within 1 s. New pods on older nodes
 * had none. GKE makes the readiness of a pod wait for the load balancer health
 * check, so the pod also stays out of the Service until then.
 */

/** Default port of the probe server. `B2B_PROBE_PORT` overrides it. */
export const PROBE_PORT = 9001

/** Interval of the main-thread heartbeat. */
export const HEARTBEAT_INTERVAL_MS = 1_000

/**
 * Largest heartbeat age that `/ready` accepts. It equals the load balancer
 * backend timeout (30 s): a main thread that runs no timer for that long
 * cannot answer a request before the load balancer gives up on it.
 */
export const READY_MAX_STALL_MS = 30_000

/**
 * Largest heartbeat age that `/live` accepts. Four times the readiness limit:
 * only a main thread that is stuck, not one that is busy, is restarted.
 */
export const LIVE_MAX_STALL_MS = 120_000

/**
 * Time of the node's boot, in milliseconds since the epoch, from
 * `/proc/uptime`. A container shares the uptime of its node. Undefined where
 * the file does not exist, such as on macOS.
 */
export function nodeBootTime(
  now: number = Date.now(),
  read: () => string = () => readFileSync("/proc/uptime", "utf8")
): number | undefined {
  let uptime: number
  try {
    uptime = Number.parseFloat(read().split(" ")[0])
  } catch {
    return undefined
  }
  return Number.isFinite(uptime) && uptime >= 0 ? now - Math.round(uptime * 1000) : undefined
}

/**
 * Reads the smallest node uptime for `/ready`, in milliseconds. A missing or
 * blank `B2B_READY_MIN_NODE_UPTIME_SECONDS` gives 0, which turns the check off.
 */
export function minNodeUptime(env: Record<string, string | undefined> = process.env): number {
  const value = env.B2B_READY_MIN_NODE_UPTIME_SECONDS?.trim()
  if (!value) {
    return 0
  }
  if (!/^\d+$/.test(value)) {
    // Startup configuration error before Medusa loads: no HTTP response maps to it.
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(
      `B2B_READY_MIN_NODE_UPTIME_SECONDS must be a whole number of seconds. Received "${value}".`
    )
  }
  return Number(value) * 1000
}

/**
 * The node age check of `/ready`. Without a boot time the check passes: a
 * pod that cannot read its node uptime serves as it did before the check.
 */
export type NodeAgeCheck = {
  /** Smallest node uptime, in milliseconds. 0 turns the check off. */
  minUptimeMs: number
  /** Time of the node's boot, in milliseconds since the epoch. */
  bootAt?: number
}

const noNodeAgeCheck: NodeAgeCheck = { minUptimeMs: 0 }

/** Layout of the shared memory: the heartbeat time, then the serving flag. */
const HEARTBEAT_INDEX = 0
const SERVING_INDEX = 2
const SHARED_BYTES = 16

const installed = Symbol.for("b2b.probeServer")
const threadMarker = "b2bProbeServer"

export type ProbeState = {
  /** Time of the last main-thread heartbeat, in milliseconds since the epoch. */
  heartbeatAt: number
  /** Whether the main HTTP server listens. */
  serving: boolean
}

export type ProbeAnswer = { status: number; body: string }

/** The answer of one probe request. */
export function probeAnswer(
  path: string,
  state: ProbeState,
  now: number,
  nodeAge: NodeAgeCheck = noNodeAgeCheck
): ProbeAnswer {
  const stall = Math.max(0, now - state.heartbeatAt)
  const stallText = `heartbeat ${(stall / 1000).toFixed(1)} s ago`
  switch (path.split("?")[0]) {
    case "/ready": {
      if (!state.serving) {
        return { status: 503, body: "starting" }
      }
      const uptime = nodeAge.bootAt === undefined ? undefined : now - nodeAge.bootAt
      if (uptime !== undefined && uptime < nodeAge.minUptimeMs) {
        return {
          status: 503,
          body: `new node, up ${(uptime / 1000).toFixed(1)} s of ${(nodeAge.minUptimeMs / 1000).toFixed(0)} s`,
        }
      }
      return stall <= READY_MAX_STALL_MS
        ? { status: 200, body: `ready, ${stallText}` }
        : { status: 503, body: `main thread stalled, ${stallText}` }
    }
    case "/live":
      return stall <= LIVE_MAX_STALL_MS
        ? { status: 200, body: `live, ${stallText}` }
        : { status: 503, body: `main thread stuck, ${stallText}` }
    default:
      return { status: 404, body: "not found" }
  }
}

/** Shared memory that the main thread writes and the probe thread reads. */
export class ProbeMemory {
  readonly buffer: SharedArrayBuffer
  private readonly heartbeat: BigInt64Array
  private readonly flags: Int32Array

  constructor(buffer: SharedArrayBuffer = new SharedArrayBuffer(SHARED_BYTES)) {
    this.buffer = buffer
    this.heartbeat = new BigInt64Array(buffer, 0, 1)
    this.flags = new Int32Array(buffer)
  }

  beat(now: number = Date.now()): void {
    Atomics.store(this.heartbeat, HEARTBEAT_INDEX, BigInt(now))
  }

  setServing(serving: boolean): void {
    Atomics.store(this.flags, SERVING_INDEX, serving ? 1 : 0)
  }

  read(): ProbeState {
    return {
      heartbeatAt: Number(Atomics.load(this.heartbeat, HEARTBEAT_INDEX)),
      serving: Atomics.load(this.flags, SERVING_INDEX) === 1,
    }
  }
}

/** Creates the HTTP server of the probe thread. */
export function createProbeServer(
  memory: ProbeMemory,
  now: () => number = Date.now,
  nodeAge: NodeAgeCheck = noNodeAgeCheck
): http.Server {
  return http.createServer((request, response) => {
    const answer =
      request.method === "GET" || request.method === "HEAD"
        ? probeAnswer(request.url ?? "/", memory.read(), now(), nodeAge)
        : { status: 405, body: "method not allowed" }
    response.writeHead(answer.status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(answer.body),
    })
    response.end(request.method === "HEAD" ? undefined : answer.body)
  })
}

/**
 * Reads the probe port. A missing or blank `B2B_PROBE_PORT` gives the
 * default; any other value must be a TCP port.
 */
export function probePort(env: Record<string, string | undefined> = process.env): number {
  const value = env.B2B_PROBE_PORT?.trim()
  if (!value) {
    return PROBE_PORT
  }
  const port = Number(value)
  if (!/^\d+$/.test(value) || port < 1 || port > 65_535) {
    // Startup configuration error before Medusa loads: no HTTP response maps to it.
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(`B2B_PROBE_PORT must be a TCP port from 1 to 65535. Received "${value}".`)
  }
  return port
}

type ThreadData = {
  [threadMarker]: { port: number; buffer: SharedArrayBuffer; nodeAge: NodeAgeCheck }
}

/**
 * Starts the heartbeat, marks the process as serving while an HTTP server of
 * `serverClass` listens, and starts the probe thread. The preload module
 * `src/preload/probes.ts` calls it before Medusa loads. A second call and a
 * call from a worker thread do nothing. Returns the shared memory and the
 * probe thread, or nothing when it did not install.
 */
export function installProbes(
  options: { port?: number; serverClass?: typeof http.Server; nodeAge?: NodeAgeCheck } = {}
): { memory: ProbeMemory; thread: Worker } | undefined {
  const serverClass = options.serverClass ?? http.Server
  const prototype = serverClass.prototype as http.Server & { [installed]?: true }
  if (!isMainThread || prototype[installed]) {
    return undefined
  }
  prototype[installed] = true

  const memory = new ProbeMemory()
  memory.beat()
  setInterval(() => memory.beat(), HEARTBEAT_INTERVAL_MS).unref()

  const listen = prototype.listen
  prototype.listen = function (this: http.Server, ...args: unknown[]) {
    this.once("listening", () => memory.setServing(true))
    this.once("close", () => memory.setServing(false))
    return listen.apply(this, args as Parameters<typeof listen>)
  } as typeof listen

  const minUptimeMs = minNodeUptime()
  const nodeAge = options.nodeAge ?? {
    minUptimeMs,
    bootAt: minUptimeMs > 0 ? nodeBootTime() : undefined,
  }
  const data: ThreadData = {
    [threadMarker]: { port: options.port ?? probePort(), buffer: memory.buffer, nodeAge },
  }
  const thread = new Worker(__filename, { workerData: data })
  // The probe thread must not keep a stopping process alive.
  thread.unref()
  thread.on("error", (error) => {
    // The logger of Medusa does not exist yet. The probes fail and Kubernetes
    // acts on that, so the process keeps running.
    console.error(`Probe server stopped: ${error.message}`)
  })
  return { memory, thread }
}

/** Entry point of the probe thread. */
function runProbeThread(data: ThreadData[typeof threadMarker]): void {
  const server = createProbeServer(new ProbeMemory(data.buffer), Date.now, data.nodeAge)
  server.on("error", (error) => {
    throw error
  })
  server.listen(data.port)
}

if (!isMainThread && (workerData as Partial<ThreadData> | null)?.[threadMarker]) {
  runProbeThread((workerData as ThreadData)[threadMarker])
}
