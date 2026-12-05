// @vitest-environment node
import { register } from "@/instrumentation"
import { AsyncLocalStorage } from "node:async_hooks"
import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"
import { afterEach, describe, expect, it, vi } from "vitest"

setFlagsFromString("--expose-gc")
const gc = runInNewContext("gc") as () => void

const originalAbort = AbortController.prototype.abort

afterEach(() => {
  AbortController.prototype.abort = originalAbort
  vi.unstubAllEnvs()
})

const nextMacrotask = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Renders one request as React does: the render ends in a setImmediate
 * callback that aborts the request's cache signal with an Error. A second
 * request schedules its own Immediate in the same batch. Returns a weak
 * reference to the store of the second request and keeps the first request
 * alive, as a long-lived reference does in the server.
 */
const renderConcurrentRequests = async () => {
  const storage = new AsyncLocalStorage<{ payload: number[] }>()
  const firstRequest = new AbortController()
  let laterRequest: WeakRef<object> | undefined

  await new Promise<void>((done) => {
    setImmediate(() => {
      firstRequest.abort(new Error("This render completed successfully."))
    })
    storage.run({ payload: new Array(100_000).fill(1) }, () => {
      laterRequest = new WeakRef(storage.getStore()!)
      setImmediate(() => {})
    })
    setImmediate(done)
  })

  await nextMacrotask()
  gc()
  await nextMacrotask()
  gc()

  return { firstRequest, laterRequest: laterRequest! }
}

describe("abort reason release", () => {
  it("lets a finished request free the requests that ran next to it", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs")
    await register()

    const { firstRequest, laterRequest } = await renderConcurrentRequests()

    expect(firstRequest.signal.reason).toBeInstanceOf(Error)
    expect(laterRequest.deref()).toBeUndefined()
  })

  it("keeps the abort reason and its stack", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs")
    await register()

    const controller = new AbortController()
    const reason = new Error("stop")
    controller.abort(reason)

    expect(controller.signal.aborted).toBe(true)
    expect(controller.signal.reason).toBe(reason)
    expect(reason.stack).toContain("Error: stop")
  })

  it("installs the release once", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs")
    await register()
    const installed = AbortController.prototype.abort
    await register()

    expect(AbortController.prototype.abort).toBe(installed)
    expect(installed).not.toBe(originalAbort)
  })

  it("does not change the Edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge")
    await register()

    expect(AbortController.prototype.abort).toBe(originalAbort)
  })
})
