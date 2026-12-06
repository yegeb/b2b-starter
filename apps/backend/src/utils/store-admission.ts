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
 * - gets HTTP 503 with `Retry-After` when it has waited `queueTimeoutMs`
 *   (20 s by default). It would then have too little of the load balancer's
 *   30 s left to be worth starting.
 *
 * The gate refuses no other waiting request. A short wait is the cost of a
 * burst or of a pod that runs near its capacity, such as many buyers of one
 * low-stock variant: the pod serves these requests in a few seconds, well
 * within the 30 s. An earlier rule refused a request that had waited 1 s
 * while the queue had not emptied for 1 s, and it answered 503 to requests
 * that the pod would have served in time (#286).
 *
 * A request whose body may exceed `MAX_WAITING_BODY_BYTES` does not wait: it
 * gets HTTP 503 at once when no place is free.
 *
 * A request that has started always runs to its end, so the gate never cuts a
 * cart or checkout write short. A request that never starts writes nothing.
 * Other paths, such as `/health`, `/admin` and `/auth`, and CORS preflight
 * requests pass straight through.
 */

/**
 * Store API requests that run at once in one process. One event loop runs
 * them, and the API pods have no CPU limit, so the CPU count of the pod or
 * node does not size it. The limit only has to keep that event loop busy
 * while requests wait for PostgreSQL, Redis and the inventory lock. On one
 * CPU, 4, 8 and 16 served the same number of stock journeys (#286).
 */
export const DEFAULT_CONCURRENCY = 16

/** The load balancer's backend timeout: it gives up on a request after 30 s. */
export const LOAD_BALANCER_TIMEOUT_MS = 30_000

/**
 * Time of the load balancer's 30 s that a request keeps for itself once it
 * starts. A cart write takes a few seconds on a busy pod.
 */
export const REQUEST_RESERVE_MS = 10_000

/**
 * Largest `STORE_REQUEST_QUEUE_TIMEOUT_MS`: the load balancer's 30 s less the
 * time that the request keeps for itself. A number, so that
 * infra/scripts/test-manifests.sh can read it.
 */
export const MAX_QUEUE_TIMEOUT_MS = 20_000

/** Longest wait before a Store API request starts, by default: the largest. */
export const DEFAULT_QUEUE_TIMEOUT_MS = 20_000

/**
 * Time after which a started request frees its place even though its handler
 * has not ended the response. A handler that hangs would otherwise hold its
 * place for good. Four times the load balancer's 30 s, so no request that
 * someone still waits for is affected.
 */
export const HELD_LIMIT_MS = 120_000

/**
 * Largest request body that may wait. Node.js stops reading a socket once
 * the unread body of its request fills the stream buffers, and then it does
 * not see the client close the connection. Below this size the whole body
 * is read while the request waits, so a closed connection is seen and the
 * request dropped. Store API bodies are small JSON documents.
 */
export const MAX_WAITING_BODY_BYTES = 16 * 1024

/** Paths that the gate controls, tested on the lower-case path. */
export const STORE_PATH = /^\/store(?:\/|$)/

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void

export type StoreAdmissionOptions = {
  concurrency?: number
  queueTimeoutMs?: number
  heldLimitMs?: number
  log?: (message: string) => void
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
  /** Requests that got HTTP 503 at once because their body was too large to wait. */
  shed: number
  /** Started requests that held their place for `heldLimitMs`. */
  held: number
}

type Waiting = {
  start: () => void
}

type Env = Record<string, string | undefined>

function readPositiveInteger(env: Env, name: string, fallback: number, max = Infinity): number {
  const raw = env[name]?.trim()
  if (!raw) {
    return fallback
  }
  if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > max) {
    const limit = max === Infinity ? "" : ` up to ${max}`
    // The preload runs before Medusa and its MedusaError exist.
    // eslint-disable-next-line @medusajs/use-medusa-error-not-generic-error
    throw new Error(`${name} must be a positive whole number${limit}. Got: ${raw}`)
  }
  return Number(raw)
}

/**
 * Reads `STORE_REQUEST_CONCURRENCY` and `STORE_REQUEST_QUEUE_TIMEOUT_MS`.
 * Unset or blank, each keeps its default.
 */
export function readStoreAdmissionOptions(
  env: Env = process.env
): Required<Pick<StoreAdmissionOptions, "concurrency" | "queueTimeoutMs">> {
  return {
    concurrency: readPositiveInteger(env, "STORE_REQUEST_CONCURRENCY", DEFAULT_CONCURRENCY),
    queueTimeoutMs: readPositiveInteger(
      env,
      "STORE_REQUEST_QUEUE_TIMEOUT_MS",
      DEFAULT_QUEUE_TIMEOUT_MS,
      MAX_QUEUE_TIMEOUT_MS
    ),
  }
}

/**
 * Whether the gate controls a request. Express matches routes without regard
 * to case and also routes an absolute-form target such as
 * `http://host/store/carts`, so the test uses the lower-case path of the
 * target. CORS preflight requests do no work and pass.
 */
export function isStoreRequest(request: http.IncomingMessage): boolean {
  if (request.method === "OPTIONS") {
    return false
  }
  let target = request.url ?? "/"
  if (!target.startsWith("/")) {
    try {
      target = new URL(target).pathname
    } catch {
      // Express cannot route a target that is not a URL either.
      return false
    }
  }
  return STORE_PATH.test(target.split(/[?#]/, 1)[0].toLowerCase())
}

/** Whether a request may carry a body larger than `MAX_WAITING_BODY_BYTES`. */
function hasLargeBody(request: http.IncomingMessage): boolean {
  if (request.headers["transfer-encoding"] !== undefined) {
    return true
  }
  const length = Number(request.headers["content-length"] ?? 0)
  return !(length <= MAX_WAITING_BODY_BYTES)
}

/**
 * Answers a request that the gate refuses. Medusa's error body shape.
 * `close` ends the connection after the answer, so Node.js does not read
 * the rest of a large body first.
 */
function sendBusy(response: http.ServerResponse, close = false): void {
  const body = JSON.stringify({
    type: "unexpected_state",
    message: "The server is busy. Try again in a moment.",
  })
  response.writeHead(503, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Retry-After": "1",
    ...(close ? { Connection: "close" } : {}),
  })
  response.end(body)
}

/** Wraps a request handler with the gate. */
export function createStoreAdmission(handler: Handler, options: StoreAdmissionOptions = {}) {
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS
  const heldLimitMs = options.heldLimitMs ?? HELD_LIMIT_MS
  const log = options.log ?? ((message: string) => console.warn(message))
  const queue: Waiting[] = []
  const stats: StoreAdmissionStats = {
    running: 0,
    waiting: 0,
    started: 0,
    abandoned: 0,
    timedOut: 0,
    shed: 0,
    held: 0,
  }

  const remove = (entry: Waiting) => {
    const index = queue.indexOf(entry)
    if (index >= 0) {
      queue.splice(index, 1)
    }
  }

  // Starts waiting requests while places are free. It runs from
  // `setImmediate`, not inside the `end` call of the response that freed the
  // place, so one handler never runs inside another one's call stack.
  const startWaiting = () => {
    while (stats.running < concurrency && queue.length > 0) {
      const entry = queue[0]
      remove(entry)
      entry.start()
    }
  }

  const run = (request: http.IncomingMessage, response: http.ServerResponse) => {
    stats.running++
    stats.started++
    let released = false
    const release = () => {
      if (!released) {
        released = true
        clearTimeout(heldTimer)
        stats.running--
        setImmediate(startWaiting)
      }
    }
    const heldTimer = setTimeout(() => {
      stats.held++
      log(
        `store admission: ${request.method} ${request.url} held its place for ${heldLimitMs} ms ` +
          `without ending its response; the place is free again`
      )
      release()
    }, heldLimitMs)
    heldTimer.unref()
    // A response whose client has gone still ends when the handler finishes
    // its work, and only then is its place free for the next request.
    const end = response.end
    response.end = function (this: http.ServerResponse, ...args: unknown[]) {
      release()
      return end.apply(this, args as Parameters<typeof end>)
    } as typeof end
    response.once("finish", release)
    handler(request, response)
  }

  const gated: Handler = (request, response) => {
    if (!isStoreRequest(request)) {
      handler(request, response)
      return
    }
    // A free place goes to a waiting request first, in arrival order.
    if (stats.running < concurrency && queue.length === 0) {
      run(request, response)
      return
    }
    // A request that cannot wait safely is refused at once: while it waited,
    // the gate could not see its client leave (see MAX_WAITING_BODY_BYTES).
    if (hasLargeBody(request)) {
      stats.shed++
      sendBusy(response, true)
      return
    }

    const leave = () => {
      clearTimeout(timer)
      response.off("close", onClose)
      stats.waiting--
    }
    // `close` before the response has started: the client closed the
    // connection, as the load balancer does after 30 s.
    const onClose = () => {
      leave()
      remove(entry)
      stats.abandoned++
    }
    const timer = setTimeout(() => {
      leave()
      remove(entry)
      stats.timedOut++
      sendBusy(response)
    }, queueTimeoutMs)
    // `startWaiting` already took the entry from the queue.
    const entry: Waiting = {
      start: () => {
        leave()
        run(request, response)
      },
    }
    response.once("close", onClose)
    queue.push(entry)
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
 * Once a minute in which the gate turned requests away, it logs its counts
 * and the requests that run and wait. Calling it more than once has no
 * further effect.
 */
export function installStoreAdmission(
  httpModule: typeof http = http,
  options: StoreAdmissionOptions = readStoreAdmissionOptions(),
  log: (message: string) => void = (message) => console.warn(message)
): void {
  const target = httpModule as typeof http & { [installed]?: true }
  if (target[installed]) {
    return
  }
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY
  const queueTimeoutMs = options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS
  const heldLimitMs = options.heldLimitMs ?? HELD_LIMIT_MS
  const createServer = httpModule.createServer
  httpModule.createServer = function (...args: unknown[]) {
    const index = args.findIndex((arg) => typeof arg === "function")
    if (index >= 0) {
      const gate = createStoreAdmission(args[index] as Handler, { log, ...options })
      args[index] = gate.handler
      const counts = () => [gate.stats.abandoned, gate.stats.timedOut, gate.stats.shed, gate.stats.held]
      let reported = counts()
      setInterval(() => {
        const now = counts()
        if (now.some((count, i) => count !== reported[i])) {
          const [abandoned, timedOut, shed, held] = now.map((count, i) => count - reported[i])
          log(
            `store admission in the last minute: ${abandoned} waiting requests abandoned by their client, ` +
              `${timedOut} answered 503 after ${queueTimeoutMs} ms, ${shed} answered 503 for a large body, ` +
              `${held} freed after ${heldLimitMs} ms; now ${gate.stats.running} running ` +
              `(limit ${concurrency}) and ${gate.stats.waiting} waiting`
          )
          reported = now
        }
      }, 60_000).unref()
    }
    return createServer.apply(this, args as Parameters<typeof createServer>)
  } as typeof createServer
  target[installed] = true
}
