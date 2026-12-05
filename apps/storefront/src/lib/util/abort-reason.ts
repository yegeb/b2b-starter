// Release the call sites of Error abort reasons (#262).
//
// React aborts the cache signal of each server render when the render ends,
// with a new Error as the reason. V8 keeps the raw call sites of an Error
// until something reads its `stack`. Here they hold the Node.js Immediate in
// which React flushed the render. A Node.js Immediate that has run still
// links to the next Immediates of its batch, and each of them holds the async
// context of a request: its React and Next.js stores and its response. Under
// load, the batches of concurrent requests overlap. Then one long-lived store
// keeps every later request in memory, until the server runs out of heap.
//
// Reading `stack` makes V8 format the trace and drop the call sites, so a
// finished request no longer keeps other requests.

const installed = Symbol.for("b2b-starter.abort-reason-release")

type PatchedAbort = AbortController["abort"] & { [installed]?: true }

const formatStack = (reason: unknown) => {
  if (reason instanceof Error) {
    void reason.stack
  }
}

/** Format the stack of each Error abort reason as soon as it is set. */
export const installAbortReasonRelease = () => {
  const original = AbortController.prototype.abort as PatchedAbort

  if (original[installed]) {
    return
  }

  const abort: PatchedAbort = function (this: AbortController, reason?: unknown) {
    original.call(this, reason)
    formatStack(this.signal.reason)
  }
  abort[installed] = true

  AbortController.prototype.abort = abort
}
