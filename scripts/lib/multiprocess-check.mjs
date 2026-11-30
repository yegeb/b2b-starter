// Helpers for the multi-process check (scripts/check-multiprocess.mjs).
// Everything here is pure, so tests can run it without a database or Redis.

export { redact } from "./migration-replay.mjs"

/** Prefix of the log lines that the backend fixtures write for the check. */
export const MARKER = "MULTIPROCESS_CHECK"

/**
 * Splits a byte stream into lines and hands each complete line to a callback.
 * A partial line stays buffered until its newline arrives or `flush` runs.
 */
export class LineSplitter {
  #buffer = ""
  #onLine

  constructor(onLine) {
    this.#onLine = onLine
  }

  push(chunk) {
    this.#buffer += chunk.toString("utf8")
    const lines = this.#buffer.split(/\r?\n/)
    this.#buffer = lines.pop() ?? ""
    for (const line of lines) this.#onLine(line)
  }

  flush() {
    if (this.#buffer) this.#onLine(this.#buffer)
    this.#buffer = ""
  }
}

/**
 * Reads the text that a log line carries. The backend writes JSON lines in
 * production mode, with the text under `message`. Other lines are returned as
 * they are.
 */
export function logMessage(line) {
  const trimmed = line.trim()
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed)
      if (typeof parsed.message === "string") return parsed.message
    } catch {
      // Not JSON: fall through and use the raw line.
    }
  }
  return line
}

/**
 * Parses a fixture line such as
 * `MULTIPROCESS_CHECK subscriber event=customer.created id=cus_1 process=worker`.
 * Returns null for any other line. The first word after the marker is the
 * kind. Everything after it is `key=value` pairs. A value is either one word
 * without spaces, which covers the compact JSON that the fixtures print, or a
 * double-quoted string.
 */
export function parseMarker(line) {
  const message = logMessage(line)
  const start = message.indexOf(`${MARKER} `)
  if (start === -1) return null

  const rest = message.slice(start + MARKER.length + 1)
  const [kind, ...tail] = rest.split(" ")
  const fields = {}
  const text = tail.join(" ")
  const pattern = /(\w+)=("(?:[^"\\]|\\.)*"|\S+)/g
  for (const match of text.matchAll(pattern)) {
    fields[match[1]] = match[2]
  }
  return { kind, fields }
}

/** Finds the `key=value` pair of the session cookie in a `Set-Cookie` header. */
export function sessionCookie(setCookie, name = "connect.sid") {
  const headers = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []
  for (const header of headers) {
    const pair = header.split(";")[0]
    if (pair.startsWith(`${name}=`)) return pair
  }
  return null
}

/**
 * Validates the Redis connection string for the check. The check must run
 * against a password-protected Redis, because that is how the backend is
 * deployed. The path of the URL selects the Redis database number.
 */
export function describeRedisUrl(value) {
  if (!value) {
    throw new Error(
      "Set MULTIPROCESS_CHECK_REDIS_URL to the connection string of a disposable, password-protected Redis."
    )
  }
  const url = new URL(value)
  if (!["redis:", "rediss:"].includes(url.protocol)) {
    throw new Error("MULTIPROCESS_CHECK_REDIS_URL must start with redis:// or rediss://.")
  }
  if (!url.password) {
    throw new Error(
      "MULTIPROCESS_CHECK_REDIS_URL has no password. Run the check against a password-protected Redis."
    )
  }
  const database = url.pathname.replace(/^\//, "")
  return {
    url: url.href,
    password: decodeURIComponent(url.password),
    rawPassword: url.password,
    database: database === "" ? 0 : Number(database),
  }
}

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"]

/**
 * Validates the Pub/Sub emulator address and returns it as `host:port`. Only a
 * loopback emulator is allowed, so the check can never reach Google Cloud.
 */
export function describeEmulatorHost(value) {
  const host = value?.trim()
  if (!host) {
    throw new Error(
      "Set MULTIPROCESS_CHECK_PUBSUB_EMULATOR_HOST to the host:port of a local Pub/Sub emulator."
    )
  }
  const match = /^(localhost|127\.0\.0\.1|\[::1\]):(\d{1,5})$/.exec(host)
  if (!match || !LOOPBACK_HOSTS.includes(match[1]) || Number(match[2]) < 1 || Number(match[2]) > 65535) {
    throw new Error(
      "MULTIPROCESS_CHECK_PUBSUB_EMULATOR_HOST must be a loopback host:port, for example 127.0.0.1:8085."
    )
  }
  return host
}

/** The part of a Redis key before its first colon, or the whole key. */
export const keyFamily = (key) => key.split(":")[0]

/** Counts Redis keys per family, sorted by family name. */
export function countKeyFamilies(keys) {
  const counts = {}
  for (const key of keys) {
    const family = keyFamily(key)
    counts[family] = (counts[family] ?? 0) + 1
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)))
}

/**
 * Groups subscriber lines by customer ID. The result maps each ID to the list
 * of processes that ran the subscriber for it, in log order.
 */
export function subscriberRuns(markers) {
  const runs = {}
  for (const { kind, fields } of markers) {
    if (kind !== "subscriber" || !fields.id) continue
    ;(runs[fields.id] ??= []).push(fields.process)
  }
  return runs
}

/** Renders the check results as a Markdown table plus a verdict line. */
export function renderResults(results) {
  const rows = results.map(
    (result) =>
      `| ${result.phase} | ${result.name} | ${result.ok ? "PASS" : "FAIL"} | ${String(
        result.detail ?? ""
      ).replaceAll("|", "\\|")} |`
  )
  const failed = results.filter((result) => !result.ok).length
  return [
    "| Phase | Check | Result | Detail |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    failed === 0
      ? `All ${results.length} checks passed.`
      : `${failed} of ${results.length} checks failed.`,
  ].join("\n")
}
