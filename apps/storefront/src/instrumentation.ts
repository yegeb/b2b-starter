// Runs once when the server starts, before it handles a request.
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { installAbortReasonRelease } = await import("@/lib/util/abort-reason")
    installAbortReasonRelease()
  }
}
