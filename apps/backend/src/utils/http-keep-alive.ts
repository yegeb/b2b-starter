import http from "node:http"

/**
 * The Google Cloud external Application Load Balancer keeps an idle
 * connection to a backend open for up to 600 s and reuses it. Node.js closes
 * an idle keep-alive connection after 5 s by default. When the backend closes
 * a connection while the load balancer sends a request on it, the client gets
 * HTTP 503 with `backend_connection_closed_before_data_sent_to_client` (#196).
 * The backend must therefore keep idle connections open longer than the load
 * balancer does.
 */
export const LOAD_BALANCER_KEEP_ALIVE_MS = 600_000

/** Idle keep-alive time of the backend: 20 s more than the load balancer. */
export const KEEP_ALIVE_TIMEOUT_MS = LOAD_BALANCER_KEEP_ALIVE_MS + 20_000

/**
 * Time to receive the headers of a request. Google recommends a value above
 * the keep-alive timeout. Node.js 22 starts this timer at the first byte of a
 * request, not at the start of the idle time, so it does not end idle
 * connections; `requestTimeout` (300 s by default) still limits slow requests.
 */
export const HEADERS_TIMEOUT_MS = KEEP_ALIVE_TIMEOUT_MS + 1_000

const installed = Symbol.for("b2b.httpKeepAliveTimeouts")

/** Sets the keep-alive and headers timeouts of one server. */
export function applyKeepAliveTimeouts(server: http.Server): void {
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS
  server.headersTimeout = HEADERS_TIMEOUT_MS
}

/**
 * Makes every `http.Server` of this process apply the timeouts when it
 * starts to listen. Medusa creates its server in `medusa start` without an
 * option for these timeouts, so the preload module
 * `src/preload/http-keep-alive.ts` calls this before Medusa loads. Calling it
 * more than once has no further effect.
 */
export function installKeepAliveTimeouts(serverClass: typeof http.Server = http.Server): void {
  const prototype = serverClass.prototype as http.Server & { [installed]?: true }
  if (prototype[installed]) {
    return
  }
  const listen = prototype.listen
  prototype.listen = function (this: http.Server, ...args: unknown[]) {
    applyKeepAliveTimeouts(this)
    return listen.apply(this, args as Parameters<typeof listen>)
  } as typeof listen
  prototype[installed] = true
}
