import { spawn } from "node:child_process"
import http from "node:http"
import net from "node:net"
import {
  HEARTBEAT_INTERVAL_MS,
  LIVE_MAX_STALL_MS,
  PROBE_PORT,
  ProbeMemory,
  READY_MAX_STALL_MS,
  createProbeServer,
  installProbes,
  minNodeUptime,
  nodeBootTime,
  probeAnswer,
  probePort,
} from "../probe-server"

// A subclass, so the test does not change http.Server for the other suites.
class TestServer extends http.Server {}

const servers: http.Server[] = []

function listen(server: http.Server): Promise<number> {
  servers.push(server)
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port))
  })
}

function close(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = net.createServer()
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as net.AddressInfo).port
      probe.close(() => resolve(port))
    })
  })
}

async function get(port: number, path: string, method = "GET") {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, { method })
  return { status: response.status, body: await response.text() }
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  const end = Date.now() + 10_000
  for (;;) {
    try {
      const value = await read()
      if (done(value) || Date.now() > end) {
        return value
      }
    } catch (error) {
      if (Date.now() > end) {
        throw error
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(close))
})

describe("probe answers", () => {
  const now = 1_000_000_000

  it("keeps the readiness limit at the load balancer timeout and liveness well above it", () => {
    expect(READY_MAX_STALL_MS).toBe(30_000)
    expect(LIVE_MAX_STALL_MS).toBe(4 * READY_MAX_STALL_MS)
    expect(HEARTBEAT_INTERVAL_MS).toBeLessThan(READY_MAX_STALL_MS / 10)
  })

  it("is not ready before the HTTP server listens", () => {
    expect(probeAnswer("/ready", { heartbeatAt: now, serving: false }, now)).toEqual({
      status: 503,
      body: "starting",
    })
  })

  it("is ready while the main thread runs timers, however busy", () => {
    const state = { heartbeatAt: now - READY_MAX_STALL_MS, serving: true }
    expect(probeAnswer("/ready", state, now).status).toBe(200)
    expect(probeAnswer("/ready?verbose=1", state, now).status).toBe(200)
  })

  it("is not ready when the main thread runs no timer for longer than the limit", () => {
    const answer = probeAnswer("/ready", { heartbeatAt: now - READY_MAX_STALL_MS - 1, serving: true }, now)
    expect(answer.status).toBe(503)
    expect(answer.body).toBe("main thread stalled, heartbeat 30.0 s ago")
  })

  it("stays live while the main thread is slow, and fails when it is stuck", () => {
    const serving = { serving: false }
    expect(probeAnswer("/live", { ...serving, heartbeatAt: now - LIVE_MAX_STALL_MS }, now).status).toBe(200)
    expect(probeAnswer("/live", { ...serving, heartbeatAt: now - LIVE_MAX_STALL_MS - 1 }, now).status).toBe(503)
  })

  it("is not ready on a node that has run for less than the smallest uptime", () => {
    const nodeAge = { minUptimeMs: 300_000, bootAt: now - 299_900 }
    const state = { heartbeatAt: now, serving: true }
    expect(probeAnswer("/ready", state, now, nodeAge)).toEqual({
      status: 503,
      body: "new node, up 299.9 s of 300 s",
    })
    expect(probeAnswer("/ready", state, now + 100, nodeAge).status).toBe(200)
    expect(probeAnswer("/live", state, now, nodeAge).status).toBe(200)
  })

  it("reports a starting server before a new node, and a stall only on an old node", () => {
    const nodeAge = { minUptimeMs: 300_000, bootAt: now - 1_000 }
    expect(probeAnswer("/ready", { heartbeatAt: now, serving: false }, now, nodeAge).body).toBe("starting")
    const stalled = { heartbeatAt: now - READY_MAX_STALL_MS - 1, serving: true }
    expect(probeAnswer("/ready", stalled, now, nodeAge).body).toMatch(/^new node/)
    expect(probeAnswer("/ready", stalled, now, { ...nodeAge, bootAt: now - 300_000 }).body).toMatch(
      /^main thread stalled/
    )
  })

  it("is ready on any node when the node uptime is unknown or the check is off", () => {
    const state = { heartbeatAt: now, serving: true }
    expect(probeAnswer("/ready", state, now, { minUptimeMs: 300_000 }).status).toBe(200)
    expect(probeAnswer("/ready", state, now, { minUptimeMs: 0, bootAt: now }).status).toBe(200)
  })

  it("answers 404 for other paths", () => {
    expect(probeAnswer("/health", { heartbeatAt: now, serving: true }, now).status).toBe(404)
  })
})

describe("node age", () => {
  it("reads the boot time from the node uptime", () => {
    expect(nodeBootTime(1_000_000, () => "123.45 456.78\n")).toBe(1_000_000 - 123_450)
  })

  it("has no boot time where the uptime cannot be read", () => {
    expect(
      nodeBootTime(1_000_000, () => {
        throw new Error("ENOENT")
      })
    ).toBeUndefined()
    expect(nodeBootTime(1_000_000, () => "")).toBeUndefined()
    expect(nodeBootTime(1_000_000, () => "-1 0")).toBeUndefined()
  })

  it("reads the smallest node uptime in seconds and is off by default", () => {
    expect(minNodeUptime({})).toBe(0)
    expect(minNodeUptime({ B2B_READY_MIN_NODE_UPTIME_SECONDS: " " })).toBe(0)
    expect(minNodeUptime({ B2B_READY_MIN_NODE_UPTIME_SECONDS: "300" })).toBe(300_000)
  })

  it("refuses a value that is not a whole number of seconds", () => {
    for (const value of ["-1", "5m", "1.5", "300s"]) {
      expect(() => minNodeUptime({ B2B_READY_MIN_NODE_UPTIME_SECONDS: value })).toThrow(
        "B2B_READY_MIN_NODE_UPTIME_SECONDS"
      )
    }
  })
})

describe("probe memory", () => {
  it("shares the heartbeat and the serving flag between views of one buffer", () => {
    const writer = new ProbeMemory()
    const reader = new ProbeMemory(writer.buffer)
    expect(reader.read()).toEqual({ heartbeatAt: 0, serving: false })
    writer.beat(1_796_487_606_123)
    writer.setServing(true)
    expect(reader.read()).toEqual({ heartbeatAt: 1_796_487_606_123, serving: true })
    writer.setServing(false)
    expect(reader.read().serving).toBe(false)
  })
})

describe("probe server", () => {
  it("answers GET and HEAD from the shared memory and refuses other methods", async () => {
    const memory = new ProbeMemory()
    memory.beat(5_000)
    memory.setServing(true)
    const port = await listen(createProbeServer(memory, () => 6_000))
    expect(await get(port, "/ready")).toEqual({ status: 200, body: "ready, heartbeat 1.0 s ago" })
    expect(await get(port, "/live", "HEAD")).toEqual({ status: 200, body: "" })
    expect((await get(port, "/ready", "POST")).status).toBe(405)
  })

  it("keeps a pod on a new node out of the load balancer until the node is old enough", async () => {
    const memory = new ProbeMemory()
    memory.beat(5_000)
    memory.setServing(true)
    let now = 6_000
    const port = await listen(createProbeServer(memory, () => now, { minUptimeMs: 300_000, bootAt: 0 }))
    expect(await get(port, "/ready")).toEqual({ status: 503, body: "new node, up 6.0 s of 300 s" })
    now = 300_000
    memory.beat(299_500)
    expect((await get(port, "/ready")).status).toBe(200)
  })
})

describe("probe port", () => {
  it("defaults to 9001 and accepts a TCP port", () => {
    expect(probePort({})).toBe(PROBE_PORT)
    expect(PROBE_PORT).toBe(9001)
    expect(probePort({ B2B_PROBE_PORT: " " })).toBe(PROBE_PORT)
    expect(probePort({ B2B_PROBE_PORT: "9101" })).toBe(9101)
  })

  it("refuses a value that is not a TCP port", () => {
    for (const value of ["0", "65536", "90o1", "-1", "9001.5"]) {
      expect(() => probePort({ B2B_PROBE_PORT: value })).toThrow("B2B_PROBE_PORT")
    }
  })
})

describe("installed probes", () => {
  let port: number
  let installation: ReturnType<typeof installProbes>

  beforeAll(async () => {
    port = await freePort()
    installation = installProbes({ port, serverClass: TestServer })
  })

  afterAll(async () => {
    await installation?.thread.terminate()
  })

  it("installs once", () => {
    expect(installation).toBeDefined()
    expect(installProbes({ port, serverClass: TestServer })).toBeUndefined()
  })

  it("is live before the HTTP server listens, and ready only while it listens", async () => {
    expect((await waitFor(() => get(port, "/live"), (r) => r.status === 200)).status).toBe(200)
    expect((await get(port, "/ready")).body).toBe("starting")

    const server = new TestServer((_request, response) => response.end("ok"))
    await listen(server)
    expect((await get(port, "/ready")).status).toBe(200)

    servers.splice(servers.indexOf(server), 1)
    await close(server)
    expect((await get(port, "/ready")).body).toBe("starting")
  })

  it("answers within milliseconds while the main thread is busy", async () => {
    const server = new TestServer((_request, response) => response.end("ok"))
    await listen(server)
    // A separate process sends the probe while this thread blocks its event
    // loop, as a busy API pod does under overload.
    const child = spawn(
      process.execPath,
      [
        "-e",
        `setTimeout(async () => {
          const started = Date.now()
          const response = await fetch("http://127.0.0.1:${port}/ready")
          console.log(JSON.stringify({ status: response.status, ms: Date.now() - started }))
        }, 300)`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] }
    )
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    const exited = new Promise((resolve) => child.on("exit", resolve))

    const end = Date.now() + 3_000
    while (Date.now() < end) {
      // Busy main thread: no timer, no I/O callback runs here.
    }
    await exited
    const result = JSON.parse(output)
    expect(result.status).toBe(200)
    expect(result.ms).toBeLessThan(500)
  })
})
