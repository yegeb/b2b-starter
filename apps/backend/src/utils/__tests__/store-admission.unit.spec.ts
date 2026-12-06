import http from "node:http"
import net from "node:net"
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_QUEUE_TIMEOUT_MS,
  LOAD_BALANCER_TIMEOUT_MS,
  MAX_QUEUE_TIMEOUT_MS,
  REQUEST_RESERVE_MS,
  createStoreAdmission,
  installStoreAdmission,
  readStoreAdmissionOptions,
} from "../store-admission"

type Handler = (request: http.IncomingMessage, response: http.ServerResponse) => void

const servers: http.Server[] = []
const sockets: net.Socket[] = []

function listen(server: http.Server): Promise<number> {
  servers.push(server)
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port))
  })
}

afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.destroy())
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        })
    )
  )
})

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function until(check: () => boolean, timeoutMs = 2_000): Promise<void> {
  const end = Date.now() + timeoutMs
  while (!check()) {
    if (Date.now() > end) {
      throw new Error("condition not met in time")
    }
    await wait(5)
  }
}

/** Sends one request on its own connection and collects the raw answer. */
function send(port: number, path: string, body = "", method?: string) {
  const socket = net.connect(port, "127.0.0.1")
  sockets.push(socket)
  const answer = { text: "", closed: false }
  socket.on("data", (data) => (answer.text += data))
  socket.on("close", () => (answer.closed = true))
  socket.on("error", () => undefined)
  const head = body
    ? `POST ${path} HTTP/1.1\r\nHost: test\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n`
    : `${method ?? "GET"} ${path} HTTP/1.1\r\nHost: test\r\n\r\n`
  socket.write(head + body)
  return { socket, answer }
}

/** A handler that holds each response until the test ends it. */
function heldHandler() {
  const held: { url: string; response: http.ServerResponse }[] = []
  const handler: Handler = (request, response) => {
    held.push({ url: request.url ?? "", response })
  }
  return { held, handler }
}

describe("store admission options", () => {
  it("keeps the defaults when the variables are unset or blank", () => {
    expect(readStoreAdmissionOptions({})).toEqual({
      concurrency: DEFAULT_CONCURRENCY,
      queueTimeoutMs: DEFAULT_QUEUE_TIMEOUT_MS,
    })
    expect(readStoreAdmissionOptions({ STORE_REQUEST_CONCURRENCY: " ", STORE_REQUEST_QUEUE_TIMEOUT_MS: "" })).toEqual({
      concurrency: DEFAULT_CONCURRENCY,
      queueTimeoutMs: DEFAULT_QUEUE_TIMEOUT_MS,
    })
  })

  it("reads the variables", () => {
    expect(
      readStoreAdmissionOptions({ STORE_REQUEST_CONCURRENCY: "8", STORE_REQUEST_QUEUE_TIMEOUT_MS: "5000" })
    ).toEqual({ concurrency: 8, queueTimeoutMs: 5_000 })
  })

  it.each(["0", "-1", "1.5", "ten"])("refuses %s", (value) => {
    expect(() => readStoreAdmissionOptions({ STORE_REQUEST_CONCURRENCY: value })).toThrow(
      "STORE_REQUEST_CONCURRENCY must be a positive whole number"
    )
    expect(() => readStoreAdmissionOptions({ STORE_REQUEST_QUEUE_TIMEOUT_MS: value })).toThrow(
      "STORE_REQUEST_QUEUE_TIMEOUT_MS must be a positive whole number"
    )
  })

  it("leaves time for the request within the load balancer's 30 s", () => {
    expect(DEFAULT_QUEUE_TIMEOUT_MS).toBe(20_000)
    expect(MAX_QUEUE_TIMEOUT_MS).toBe(LOAD_BALANCER_TIMEOUT_MS - REQUEST_RESERVE_MS)
    expect(MAX_QUEUE_TIMEOUT_MS).toBeLessThanOrEqual(20_000)
    expect(readStoreAdmissionOptions({ STORE_REQUEST_QUEUE_TIMEOUT_MS: "20000" }).queueTimeoutMs).toBe(20_000)
    expect(() => readStoreAdmissionOptions({ STORE_REQUEST_QUEUE_TIMEOUT_MS: "30000" })).toThrow(
      "STORE_REQUEST_QUEUE_TIMEOUT_MS must be a positive whole number up to 20000"
    )
  })
})

describe("store admission", () => {
  it("runs at most the limit of Store API requests and starts the next in arrival order", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 2, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    const answers = ["/store/a", "/store/b", "/store/c", "/store/d"].map((path) => send(port, path).answer)
    await until(() => held.length === 2 && gate.stats.waiting === 2)
    expect(held.map((h) => h.url)).toEqual(["/store/a", "/store/b"])

    held[0].response.end("a")
    await until(() => held.length === 3)
    expect(held[2].url).toBe("/store/c")
    expect(gate.stats).toMatchObject({ running: 2, waiting: 1, started: 3 })

    held[1].response.end("b")
    held[2].response.end("c")
    await until(() => held.length === 4)
    held[3].response.end("d")
    await until(() => answers.every((answer) => answer.text.includes("HTTP/1.1 200")))
    expect(gate.stats).toMatchObject({ running: 0, waiting: 0, started: 4, abandoned: 0, timedOut: 0 })
  })

  it("passes other paths straight through when the Store API is full", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    send(port, "/store/carts")
    send(port, "/health")
    send(port, "/admin/orders")
    send(port, "/storefront")
    await until(() => held.length === 4)
    expect(held.map((h) => h.url)).toEqual(["/store/carts", "/health", "/admin/orders", "/storefront"])
    expect(gate.stats.waiting).toBe(1)
  })

  it("matches the Store API paths in any case and in absolute form", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    await until(() => held.length === 1)
    // Express routes all of these to the Store API.
    for (const path of ["/store", "/store?limit=1", "/STORE/products", "/Store/products", "http://x/store/products"]) {
      send(port, path)
    }
    await until(() => gate.stats.waiting === 5)
    // Not the Store API, and a CORS preflight that does no work.
    send(port, "/storefront")
    send(port, "/admin/store")
    send(port, "/store/carts", "", "OPTIONS")
    await until(() => held.length === 4)
    expect(held.slice(1).map((h) => h.url)).toEqual(["/storefront", "/admin/store", "/store/carts"])
    expect(gate.stats.waiting).toBe(5)
  })

  it("drops a waiting request without running it when its client closes the connection", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts/cart_1/shipping-methods", '{"option_id":"so_1"}')
    const abandoned = send(port, "/store/carts/cart_2/shipping-methods", '{"option_id":"so_1"}')
    await until(() => gate.stats.waiting === 1)

    // The load balancer closes the connection when it times out.
    abandoned.socket.destroy()
    await until(() => gate.stats.abandoned === 1)
    expect(gate.stats.waiting).toBe(0)

    held[0].response.end("ok")
    await wait(50)
    expect(held.map((h) => h.url)).toEqual(["/store/carts/cart_1/shipping-methods"])
    expect(gate.stats).toMatchObject({ running: 0, started: 1 })
  })

  it.each([1_000, 16 * 1024])(
    "drops a waiting request with a %i byte body when its client closes the connection",
    async (size) => {
      const { held, handler } = heldHandler()
      const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
      const port = await listen(http.createServer(gate.handler))

      send(port, "/store/carts")
      const abandoned = send(port, "/store/carts/cart_2/line-items", JSON.stringify({ note: "x".repeat(size - 11) }))
      await until(() => gate.stats.waiting === 1)
      await wait(20)
      abandoned.socket.destroy()
      await until(() => gate.stats.abandoned === 1)
      held[0].response.end("ok")
      await wait(50)
      expect(held).toHaveLength(1)
    }
  )

  // Node.js stops reading a socket whose request body nobody reads, so it
  // would not see the client close the connection while the request waits.
  it.each([
    ["a body larger than 16 KiB", { "Content-Length": String(200 * 1024) }],
    ["a body of unknown length", { "Transfer-Encoding": "chunked" }],
  ])("answers 503 at once instead of queueing a request with %s", async (_name, headers) => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    await until(() => held.length === 1)
    const big = http.request({ port, host: "127.0.0.1", method: "POST", path: "/store/carts", headers })
    big.on("error", () => undefined)
    const status = new Promise<number>((resolve) => big.on("response", (response) => resolve(response.statusCode ?? 0)))
    big.write("x".repeat(64 * 1024))
    expect(await status).toBe(503)
    big.destroy()
    held[0].response.end("ok")
    await wait(50)
    expect(held).toHaveLength(1)
    expect(gate.stats).toMatchObject({ waiting: 0, shed: 1 })
  })

  it("runs a request with a large body at once while a place is free", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))
    send(port, "/store/carts", "x".repeat(100 * 1024))
    await until(() => held.length === 1)
  })

  it("drops a waiting request whose client only half-closes the connection", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    const abandoned = send(port, "/store/carts")
    await until(() => gate.stats.waiting === 1)
    abandoned.socket.end()
    await until(() => gate.stats.abandoned === 1)
    held[0].response.end("ok")
    await wait(50)
    expect(held).toHaveLength(1)
  })

  it("answers 503 with Retry-After when a request waited too long, without running it", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 100 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    const late = send(port, "/store/carts").answer
    await until(() => late.text.includes("\r\n\r\n"))
    expect(late.text).toMatch(/^HTTP\/1\.1 503 /)
    expect(late.text).toMatch(/\r\nRetry-After: 1\r\n/i)
    expect(late.text).toContain('"type":"unexpected_state"')
    expect(held).toHaveLength(1)
    expect(gate.stats).toMatchObject({ running: 1, waiting: 0, timedOut: 1 })
  })

  it("keeps the place of a started request whose client left until its handler ends", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    const first = send(port, "/store/carts/cart_1/complete", "{}")
    await until(() => held.length === 1)
    send(port, "/store/carts")
    await until(() => gate.stats.waiting === 1)

    // The handler of a started request runs to its end: the gate never cuts
    // a cart or order write short, so the next request still waits.
    first.socket.destroy()
    await wait(50)
    expect(held).toHaveLength(1)
    expect(gate.stats).toMatchObject({ running: 1, waiting: 1, abandoned: 0 })

    held[0].response.end("{}")
    await until(() => held.length === 2)
    expect(gate.stats).toMatchObject({ running: 1, waiting: 0, started: 2 })
  })

  it("frees the place once when a response ends", async () => {
    const gate = createStoreAdmission(
      (_request, response) => {
        response.end("a")
        response.end()
      },
      { concurrency: 1, queueTimeoutMs: 5_000 }
    )
    const port = await listen(http.createServer(gate.handler))
    const answers = [send(port, "/store/a").answer, send(port, "/store/b").answer]
    await until(() => answers.every((answer) => answer.text.includes("HTTP/1.1 200")))
    expect(gate.stats.running).toBe(0)
  })
})

/** Sends a Store API request on a keep-alive agent and reports its answer. */
function request(port: number, agent: http.Agent, giveUpMs?: number) {
  return new Promise<{ status: number | "gone"; ms: number }>((resolve) => {
    const sentAt = Date.now()
    const req = http.request(
      { port, host: "127.0.0.1", path: "/store/carts", agent, headers: { "x-sent-at": String(sentAt) } },
      (response) => {
        response.resume()
        response.on("end", () => {
          clearTimeout(timer)
          resolve({ status: response.statusCode ?? 0, ms: Date.now() - sentAt })
        })
      }
    )
    // The client gives up as the load balancer does: it closes the connection.
    const timer =
      giveUpMs === undefined
        ? undefined
        : setTimeout(() => {
            req.destroy()
            resolve({ status: "gone", ms: Date.now() - sentAt })
          }, giveUpMs)
    req.on("error", () => undefined)
    req.end()
  })
}

describe("store admission near its capacity", () => {
  // The bug of #286: many buyers of one low-stock variant kept the queue of
  // a warm pod from emptying for a few seconds. The gate answered 503 to
  // requests that had waited over 1 s, although the pod served every one of
  // them in a few seconds.
  it("serves every request of a burst that keeps the queue full for seconds", async () => {
    const gate = createStoreAdmission((_request, response) => {
      setTimeout(() => response.end("ok"), 50)
    }, { concurrency: 2 })
    const port = await listen(http.createServer(gate.handler))
    const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity })

    // Two places at 50 ms each serve 40 requests per second. Eighty buyers
    // send their next request as soon as the last one is answered, so each
    // request waits about 2 s and the queue does not empty for 3 s.
    const answers: { status: number | "gone"; ms: number }[] = []
    const end = Date.now() + 3_000
    await Promise.all(
      Array.from({ length: 80 }, async () => {
        while (Date.now() < end) {
          answers.push(await request(port, agent))
        }
      })
    )
    agent.destroy()

    expect(Math.max(...answers.map((answer) => answer.ms))).toBeGreaterThan(1_500)
    expect(answers.filter((answer) => answer.status !== 200)).toEqual([])
    expect(gate.stats).toMatchObject({ shed: 0, timedOut: 0, abandoned: 0, running: 0, waiting: 0 })
  }, 15_000)
})

describe("store admission under overload", () => {
  // The bug of #275, scaled down tenfold: the load balancer gives up after
  // 3 s here, and a request waits at most 2 s, as 20 s of 30 s by default.
  it("serves the requests that the pod can serve in time, and drains when the clients leave", async () => {
    let gone = 0
    const gate = createStoreAdmission(
      (request, response) => {
        // Work for a client that has already left is wasted.
        if (request.socket.destroyed) {
          gone++
        }
        setTimeout(() => response.end("ok"), 25)
      },
      { concurrency: 2, queueTimeoutMs: 2_000 }
    )
    const port = await listen(http.createServer(gate.handler))
    const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity })

    // Two places at 25 ms each serve 80 requests per second. Send 160 per
    // second for 3 s: twice what the gate can serve.
    const sent: Promise<{ status: number | "gone"; ms: number }>[] = []
    const end = Date.now() + 3_000
    while (Date.now() < end) {
      for (let i = 0; i < 4; i++) {
        sent.push(request(port, agent, 3_000))
      }
      await wait(25)
    }
    const answers = await Promise.all(sent)
    const lastClientLeft = Date.now()
    await until(() => gate.stats.running === 0 && gate.stats.waiting === 0, 500)
    const drainMs = Date.now() - lastClientLeft
    agent.destroy()

    const served = answers.filter((answer) => answer.status === 200)
    // A request is refused only after it waited 2 s, and every request that
    // starts is answered before its client gives up.
    expect(served.length).toBeGreaterThan(160)
    expect(Math.max(...served.map((answer) => answer.ms))).toBeLessThan(3_000)
    expect(answers.filter((answer) => answer.status === 503).every((answer) => answer.ms >= 1_900)).toBe(true)
    expect(gate.stats.shed).toBe(0)
    expect(gate.stats.started).toBe(served.length)
    expect(gone).toBe(0)
    expect(drainMs).toBeLessThan(200)
  }, 15_000)
})

describe("store admission of a request that never ends", () => {
  it("frees the place after the limit and logs the request", async () => {
    const logged: string[] = []
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, {
      concurrency: 1,
      queueTimeoutMs: 5_000,
      heldLimitMs: 100,
      log: (message) => logged.push(message),
    })
    const port = await listen(http.createServer(gate.handler))
    send(port, "/store/hangs")
    send(port, "/store/next")
    await until(() => held.length === 2, 1_000)
    expect(gate.stats).toMatchObject({ held: 1, running: 1, waiting: 0 })
    expect(logged[0]).toMatch(/GET \/store\/hangs held its place for 100 ms/)

    // A late end of the hung response does not free a place twice.
    held[0].response.end("late")
    held[1].response.end("next")
    await until(() => gate.stats.running === 0)
    await wait(20)
    expect(gate.stats.running).toBe(0)
  })
})

describe("installed store admission", () => {
  // A copy, so the test does not change the http module for other suites.
  function httpCopy(): typeof http {
    return { createServer: http.createServer } as typeof http
  }

  it("installs once", () => {
    const module = httpCopy()
    installStoreAdmission(module, { concurrency: 1, queueTimeoutMs: 100 })
    const createServer = module.createServer
    installStoreAdmission(module, { concurrency: 1, queueTimeoutMs: 100 })
    expect(module.createServer).toBe(createServer)
    expect(http.createServer).not.toBe(createServer)
  })

  it("wraps the handler given with or without server options", async () => {
    const module = httpCopy()
    installStoreAdmission(module, { concurrency: 1, queueTimeoutMs: 100 })
    for (const create of [
      (handler: Handler) => module.createServer(handler),
      (handler: Handler) => module.createServer({}, handler),
    ]) {
      const { held, handler } = heldHandler()
      const port = await listen(create(handler))
      send(port, "/store/carts")
      const late = send(port, "/store/carts").answer
      await until(() => late.text.includes("HTTP/1.1 503"))
      expect(held).toHaveLength(1)
    }
  })

  // The bug of #275: under overload the API ran every request to its end,
  // also the ones whose client, the load balancer, had already given up.
  it("does not spend CPU on requests that clients abandoned under overload", async () => {
    const module = httpCopy()
    installStoreAdmission(module, { concurrency: 2, queueTimeoutMs: 10_000 })
    let started = 0
    // Medusa's handler: a workflow of 20 ms, then the answer. The work is
    // asynchronous here, so the clients in this process can still leave.
    const server = module.createServer((_request, response) => {
      started++
      setTimeout(() => response.end("ok"), 20)
    })
    const port = await listen(server)

    // Forty clients arrive at once and give up after 100 ms, as the load
    // balancer does after 30 s.
    const clients = Array.from({ length: 40 }, () => send(port, "/store/carts/cart_1/shipping-methods", "{}"))
    await wait(100)
    clients.forEach((client) => client.socket.destroy())
    await wait(500)

    // Without the gate all 40 requests run. With it, two run at a time, so
    // only the requests that started in the first 100 ms run.
    expect(started).toBeGreaterThanOrEqual(2)
    expect(started).toBeLessThanOrEqual(12)
  })
})
