import http from "node:http"
import net from "node:net"
import {
  DEFAULT_CONCURRENCY,
  DEFAULT_QUEUE_TIMEOUT_MS,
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
function send(port: number, path: string, body = "") {
  const socket = net.connect(port, "127.0.0.1")
  sockets.push(socket)
  const answer = { text: "", closed: false }
  socket.on("data", (data) => (answer.text += data))
  socket.on("close", () => (answer.closed = true))
  socket.on("error", () => undefined)
  const head = body
    ? `POST ${path} HTTP/1.1\r\nHost: test\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n`
    : `GET ${path} HTTP/1.1\r\nHost: test\r\n\r\n`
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
    expect(DEFAULT_QUEUE_TIMEOUT_MS).toBeLessThan(30_000)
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

  it("matches the Store API paths", async () => {
    const { held, handler } = heldHandler()
    const gate = createStoreAdmission(handler, { concurrency: 1, queueTimeoutMs: 5_000 })
    const port = await listen(http.createServer(gate.handler))

    send(port, "/store/carts")
    send(port, "/store")
    send(port, "/store?limit=1")
    await until(() => gate.stats.waiting === 2)
    expect(held).toHaveLength(1)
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
