import http from "node:http"
import net from "node:net"
import {
  HEADERS_TIMEOUT_MS,
  KEEP_ALIVE_TIMEOUT_MS,
  LOAD_BALANCER_KEEP_ALIVE_MS,
  MAX_REQUESTS_PER_SOCKET,
  installKeepAliveTimeouts,
} from "../http-keep-alive"

// A subclass, so the test does not change http.Server for the other suites.
class TestServer extends http.Server {}

const servers: http.Server[] = []

function listen(server: http.Server): Promise<number> {
  servers.push(server)
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port))
  })
}

afterEach(async () => {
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

describe("HTTP keep-alive timeouts", () => {
  const baseListen = http.Server.prototype.listen

  beforeAll(() => {
    installKeepAliveTimeouts(TestServer)
  })

  it("keeps idle connections longer than the load balancer", () => {
    expect(KEEP_ALIVE_TIMEOUT_MS).toBeGreaterThan(LOAD_BALANCER_KEEP_ALIVE_MS)
    expect(HEADERS_TIMEOUT_MS).toBeGreaterThan(KEEP_ALIVE_TIMEOUT_MS)
  })

  it("sets the timeouts when a server starts to listen", async () => {
    const server = new TestServer((_request, response) => response.end("ok"))
    expect(server.keepAliveTimeout).toBe(5_000)
    await listen(server)
    expect(server.keepAliveTimeout).toBe(KEEP_ALIVE_TIMEOUT_MS)
    expect(server.headersTimeout).toBe(HEADERS_TIMEOUT_MS)
  })

  it("adds the request limit once per server", async () => {
    const server = new TestServer((_request, response) => response.end("ok"))
    await listen(server)
    const listeners = server.listenerCount("request")
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await listen(server)
    expect(server.listenerCount("request")).toBe(listeners)
  })

  it("installs once", async () => {
    const listenBefore = TestServer.prototype.listen
    installKeepAliveTimeouts(TestServer)
    expect(TestServer.prototype.listen).toBe(listenBefore)
  })

  it("changes only the given server class", () => {
    expect(http.Server.prototype.listen).toBe(baseListen)
    expect(TestServer.prototype.listen).not.toBe(baseListen)
  })

  it("serves a second request on a connection idle longer than the Node.js default", async () => {
    const port = await listen(new TestServer((_request, response) => response.end("ok")))
    const socket = net.connect(port, "127.0.0.1")
    let received = ""
    let closed = false
    socket.on("data", (data) => (received += data))
    socket.on("close", () => (closed = true))
    const request = "GET / HTTP/1.1\r\nHost: test\r\n\r\n"
    socket.write(request)
    // Longer than the 5 s default, after which Node.js would close it.
    await new Promise((resolve) => setTimeout(resolve, 5_500))
    expect(closed).toBe(false)
    socket.write(request)
    await new Promise((resolve) => setTimeout(resolve, 200))
    socket.destroy()
    expect(received.match(/HTTP\/1\.1 200/g)).toHaveLength(2)
  }, 10_000)

  it("announces the close on the last response of a connection and then closes it", async () => {
    const port = await listen(new TestServer((_request, response) => response.end("ok")))
    const socket = net.connect(port, "127.0.0.1")
    let received = ""
    socket.on("data", (data) => (received += data))
    const closed = new Promise<void>((resolve) => socket.on("close", () => resolve()))
    // One request at a time, as the load balancer and the storefront send them.
    for (let sent = 1; sent <= MAX_REQUESTS_PER_SOCKET; sent++) {
      socket.write("GET / HTTP/1.1\r\nHost: test\r\n\r\n")
      await new Promise<void>((resolve) => {
        const check = () =>
          (received.match(/HTTP\/1\.1 200/g) ?? []).length >= sent ? resolve() : setTimeout(check, 1)
        check()
      })
    }
    await closed
    const responses = received.split("HTTP/1.1 ").slice(1)
    expect(responses).toHaveLength(MAX_REQUESTS_PER_SOCKET)
    for (const response of responses.slice(0, -1)) {
      expect(response).toMatch(/\r\nConnection: keep-alive\r\n/i)
    }
    expect(responses[responses.length - 1]).toMatch(/\r\nConnection: close\r\n/i)
  })
})
