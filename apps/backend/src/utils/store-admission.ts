import http from "node:http"

/**
 * Admission control for the Store API (#275).
 *
 * The load balancer gives up on a request after 30 s (its backend timeout)
 * and closes the connection, but Medusa keeps running the handler of that
 * request to the end. Node.js serves every accepted request at once, so an
 * overloaded API pod shares its CPU among all of them: each request gets
 * slower, more of them pass 30 s, and the pod spends its CPU on answers that
 * nobody reads. In the database stress run of 6 December 2026 (#69) the API
 * pods stayed at full CPU for minutes after the load fell to 100 users, and
 * the recovery phase still failed.
 *
 * Node.js has no setting that ends a running handler: `server.requestTimeout`
 * only limits the time to receive a request, and a Medusa workflow cannot be
 * stopped part way without leaving partial writes. The gate therefore decides
 * before the handler starts. A Store API request starts only while fewer than
 * `concurrency` Store API requests run in this process. The others wait in
 * arrival order, and a waiting request
 *
 * - is dropped without any work when its client closes the connection, as the
 *   load balancer does at 30 s, and
 * - gets HTTP 503 with `Retry-After` when it has waited `queueTimeoutMs`. It
 *   would then have too little of the 30 s left to be worth starting.
 *
 * A request that has started always runs to its end, so the gate never cuts a
 * cart or checkout write short. A request that never starts writes nothing.
 * Other paths, such as `/health`, `/admin` and `/auth`, pass straight through.
 */

/** Store API requests that run at once in one process. */
export const DEFAULT_CONCURRENCY = 16

/**
 * Longest wait before a Store API request starts. It leaves 20 s of the load
 * balancer's 30 s for the request itself.
 */
export const DEFAULT_QUEUE_TIMEOUT_MS = 10_000

/** Paths that the gate controls. */
export const STORE_PATH = /^\/store(?:[/?]|$)/

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void

export type StoreAdmissionOptions = {
  concurrency?: number
  queueTimeoutMs?: number
}

/** What the gate did since it started. */
export type StoreAdmissionStats = {
  running: number
  waiting: number
  /** Requests that started without a wait or after one. */
  started: number
  /** Waiting requests whose client closed the connection. */
  abandoned: number
  /** Waiting requests that got HTTP 503 after `queueTimeoutMs`. */
  timedOut: number
}

/** Starts a waiting request. */
type Waiting = () => void

type Env = Record<string, string | undefined>

function readPositiveInteger(env: Env, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) {
    return fallback
  }
  if (!/^[1-9][0-9]*$/.test(raw)) {
    // The preload runs before Medusa and its MedusaError exist.
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(`${name} must be a positive whole number. Got: ${raw}`)
  }
  return Number(raw)
}

/**
 * Reads `STORE_REQUEST_CONCURRENCY` and `STORE_REQUEST_QUEUE_TIMEOUT_MS`.
 * Unset or blank, each keeps its default.
 */
export function readStoreAdmissionOptions(env: Env = process.env): Required<StoreAdmissionOptions> {
  return {
    concurrency: readPositiveInteger(env, "STORE_REQUEST_CONCURRENCY", DEFAULT_CONCURRENCY),
    queueTimeoutMs: readPositiveInteger(env, "STORE_REQUEST_QUEUE_TIMEOUT_MS", DEFAULT_QUEUE_TIMEOUT_MS),
  }
}

/** Answers a request that waited too long. Medusa's error body shape. */
function sendBusy(response: http.ServerResponse): void {
  const body = JSON.stringify({
    type: "unexpected_state",
    message: "The server is busy. Try again in a moment.",
  })
  response.writeHead(503, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Retry-After": "1",
  })
  response.end(body)
}

/**
 * Calls `release` once, when the handler has ended its response. A response
 * whose client has gone still ends when the handler finishes its work, and
 * only then is its place free for the next request.
 */
function onResponseEnd(response: http.ServerResponse, release: () => void): void {
  let released = false
  const once = () => {
    if (!released) {
      released = true
      release()
    }
  }
  const end = response.end
  response.end = function (this: http.ServerResponse, ...args: unknown[]) {
    once()
    return end.apply(this, args as Parameters<typeof end>)
  } as typeof end
  response.once("finish", once)
}

/** Wraps a request handler with the gate. */
export function createStoreAdmission(handler: Handler, options: StoreAdmissionOptions = {}) {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS
  const queue: Waiting[] = []
  const stats: StoreAdmissionStats = { running: 0, waiting: 0, started: 0, abandoned: 0, timedOut: 0 }

  // Starts waiting requests while places are free. It runs from
  // `setImmediate`, not inside the `end` call of the response that freed the
  // place, so one handler never runs inside another one's call stack.
  const startWaiting = () => {
    while (stats.running < concurrency && queue.length > 0) {
      queue.shift()!()
    }
  }

  const release = () => {
    stats.running--
    setImmediate(startWaiting)
  }

  const run = (request: http.IncomingMessage, response: http.ServerResponse) => {
    stats.running++
    stats.started++
    onResponseEnd(response, release)
    handler(request, response)
  }

  const gated: Handler = (request, response) => {
    if (!STORE_PATH.test(request.url ?? "")) {
      handler(request, response)
      return
    }
    // A free place goes to a waiting request first, in arrival order.
    if (stats.running < concurrency && queue.length === 0) {
      run(request, response)
      return
    }

    const leave = () => {
      clearTimeout(timer)
      response.off("close", onClose)
      stats.waiting--
    }
    const leaveQueue = () => {
      leave()
      const index = queue.indexOf(start)
      if (index >= 0) {
        queue.splice(index, 1)
      }
    }
    // `close` before the response has started: the client closed the
    // connection, as the load balancer does after 30 s.
    const onClose = () => {
      leaveQueue()
      stats.abandoned++
    }
    const timer = setTimeout(() => {
      leaveQueue()
      stats.timedOut++
      sendBusy(response)
    }, queueTimeoutMs)
    // `startWaiting` already took this entry from the queue.
    const start: Waiting = () => {
      leave()
      run(request, response)
    }
    response.once("close", onClose)
    queue.push(start)
    stats.waiting++
  }

  return { handler: gated, stats }
}

const installed = Symbol.for("b2b.storeAdmission")

/**
 * Makes `http.createServer` of this process wrap its request handler with
 * the gate. Medusa creates its server in `medusa start` with
 * `http.createServer(handler)` and has no setting for this, so the preload
 * module `src/preload/store-admission.ts` calls this before Medusa loads.
 * Once a minute in which the gate turned requests away, it logs its counts.
 * Calling it more than once has no further effect.
 */
export function installStoreAdmission(
  httpModule: typeof http = http,
  options: Required<StoreAdmissionOptions> = readStoreAdmissionOptions(),
  log: (message: string) => void = (message) => console.warn(message)
): void {
  const target = httpModule as typeof http & { [installed]?: true }
  if (target[installed]) {
    return
  }
  const createServer = httpModule.createServer
  httpModule.createServer = function (...args: unknown[]) {
    const index = args.findIndex((arg) => typeof arg === "function")
    if (index >= 0) {
      const gate = createStoreAdmission(args[index] as Handler, options)
      args[index] = gate.handler
      let reported = { abandoned: 0, timedOut: 0 }
      setInterval(() => {
        const { abandoned, timedOut } = gate.stats
        if (abandoned !== reported.abandoned || timedOut !== reported.timedOut) {
          log(
            `store admission: ${abandoned - reported.abandoned} waiting requests abandoned by their client and ` +
              `${timedOut - reported.timedOut} answered 503 in the last minute ` +
              `(limit ${options.concurrency} running, ${options.queueTimeoutMs} ms wait)`
          )
          reported = { abandoned, timedOut }
        }
      }, 60_000).unref()
    }
    return createServer.apply(this, args as Parameters<typeof createServer>)
  } as typeof createServer
  target[installed] = true
}
