// Storefront build regression check.
//
// The check builds the storefront three times:
//   1. With the Medusa API unavailable. The build must still succeed.
//   2. With an API that answers every request with HTTP 503 and Retry-After,
//      as the Store admission gate does under load. The build must succeed and
//      send no request to that API: a release build must not depend on the
//      capacity or the data of the API it is built against.
//   3. With a migrated and seeded API. The build must succeed and must not
//      prerender product pages. The check then starts that build against the
//      API and requests a seeded product page two times: the first request
//      must render it on demand and the second must get it from the cache.
//   4. With the same API and storefront, the shared catalog cache scenario of
//      scripts/lib/catalog-cache-scenario.mjs (#317): buyers of two companies
//      always see their own prices, repeated views send no catalog request to
//      the API, and price changes reach the pages through the backend's
//      revalidation of the storefront. A proxy between the storefront and the
//      API counts the requests.
// All builds set NEXT_PUBLIC_BASE_URL, as deployments do. Next.js then
// prerenders more routes during the build than without it.
//
// Requirements:
//   - BUILD_CHECK_DATABASE_URL: a PostgreSQL connection with permission to
//     create databases. The check creates a uniquely named database
//     (build_check_<random>) on that server and drops it when it ends. It does
//     not change any other database.
//   - git and pnpm on PATH, and access to the package registry or store.
//
// Optional:
//   - BUILD_CHECK_OUTPUT_DIR: directory for logs and summary.json.
//   - BUILD_CHECK_REGION: seeded country code for the storefront (default dk).
//
// The check copies the tracked and untracked, not ignored, files of this
// checkout to a temporary directory, installs dependencies there with
// `pnpm install --frozen-lockfile`, and runs every build, migration and the API
// from that copy. It does not change build outputs or `.env` files in this
// checkout. When it ends, also on failure or on SIGINT, SIGTERM or SIGHUP, it
// stops the processes it started, drops the database it created and removes
// the temporary copy.

import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createWriteStream } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createServer as createHttpServer, request as httpRequest } from "node:http"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { runCatalogCacheScenario } from "./lib/catalog-cache-scenario.mjs"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const serverUrl = process.env.BUILD_CHECK_DATABASE_URL
if (!serverUrl) {
  console.error(
    "Set BUILD_CHECK_DATABASE_URL to a PostgreSQL connection that can create databases."
  )
  process.exit(2)
}
const databaseName = `build_check_${randomBytes(6).toString("hex")}`
const databaseUrl = new URL(serverUrl)
databaseUrl.pathname = `/${databaseName}`
const region = process.env.BUILD_CHECK_REGION || "dk"
const baseUrl = "http://localhost:8000"
const outputDir = process.env.BUILD_CHECK_OUTPUT_DIR
  ? resolve(process.env.BUILD_CHECK_OUTPUT_DIR)
  : await mkdtemp(join(tmpdir(), "storefront-build-check-"))
await mkdir(outputDir, { recursive: true })

// Remove variables that could point a build at another API or database.
const inherited = { ...process.env }
for (const name of Object.keys(inherited)) {
  if (
    name.startsWith("NEXT_PUBLIC_") ||
    name.startsWith("BUILD_CHECK_") ||
    [
      "MEDUSA_BACKEND_URL",
      "DATABASE_URL",
      "REDIS_URL",
      "JWT_SECRET",
      "COOKIE_SECRET",
    ].includes(name)
  ) {
    delete inherited[name]
  }
}

const root = await mkdtemp(join(tmpdir(), "storefront-build-check-src-"))
const backendDir = join(root, "apps/backend")
const storefrontDir = join(root, "apps/storefront")
const medusaBin = join(backendDir, "node_modules/.bin/medusa")

const backendEnv = {
  ...inherited,
  DATABASE_URL: databaseUrl.href,
  JWT_SECRET: randomBytes(32).toString("hex"),
  COOKIE_SECRET: randomBytes(32).toString("hex"),
  STORE_CORS: "http://localhost:8000",
  ADMIN_CORS: "http://localhost:9000",
  AUTH_CORS: "http://localhost:9000",
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer()
    server.unref()
    server.on("error", fail)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

const children = new Set()
let interrupted = null

function ensureNotInterrupted() {
  if (interrupted) throw new Error(`The check was interrupted by ${interrupted}.`)
}

// Start a child process that cleanup stops. Refuse to start one after an
// interrupt, so no process outlives the cleanup.
function start(command, args, options) {
  ensureNotInterrupted()
  const child = spawn(command, args, { ...options, detached: true })
  children.add(child)
  child.once("close", () => children.delete(child))
  child.once("error", () => children.delete(child))
  return child
}

// Run a command, write its output to a log file and return its exit status.
function run(command, args, { cwd, env, log }) {
  return new Promise((done, fail) => {
    const stream = createWriteStream(log)
    const child = start(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    child.stdout.pipe(stream, { end: false })
    child.stderr.pipe(stream, { end: false })
    child.on("error", fail)
    child.on("close", (code, signal) => {
      stream.end(() => done(code ?? (signal ? 128 : 1)))
    })
  })
}

// Copy the files git would commit, without ignored build outputs, .env files
// or node_modules.
async function copyCheckout() {
  const log = join(outputDir, "workspace-copy.log")
  const listing = await new Promise((done, fail) => {
    const child = start(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: checkout, stdio: ["ignore", "pipe", "inherit"] }
    )
    const chunks = []
    child.stdout.on("data", (chunk) => chunks.push(chunk))
    child.on("error", fail)
    child.on("close", (code) =>
      code === 0
        ? done(Buffer.concat(chunks).toString("utf8"))
        : fail(new Error(`git ls-files exited with status ${code}.`))
    )
  })
  const files = [...new Set(listing.split("\0").filter(Boolean))]
  let copied = 0
  for (const file of files) {
    try {
      await cp(join(checkout, file), join(root, file), { recursive: true })
      copied++
    } catch (error) {
      if (error?.code !== "ENOENT") throw error
    }
  }
  await writeFile(log, `Copied ${copied} files from ${checkout} to ${root}.\n`)
}

async function withDatabaseServer(action) {
  const { Client } = createRequire(join(backendDir, "package.json"))("pg")
  const client = new Client({ connectionString: serverUrl })
  await client.connect()
  try {
    return await action(client)
  } finally {
    await client.end()
  }
}

async function step(name, command, args, options) {
  const log = join(outputDir, `${name}.log`)
  const status = await run(command, args, { ...options, log })
  if (status !== 0) {
    throw new Error(`${name} exited with status ${status}. See ${log}.`)
  }
}

// Find the build stage and the route that failed, from the Next.js output.
function analyzeBuildLog(text) {
  const pages = [...text.matchAll(/Generating static pages[^(]*\((\d+)\/(\d+)\)/g)].at(-1)
  const collect = text.match(/Failed to collect page data for (\S+)/)
  const prerender = text.match(/Error occurred prerendering page "([^"]+)"/)
  let failure = null
  if (collect) {
    failure = { stage: "collect page data", route: collect[1] }
  } else if (prerender) {
    failure = { stage: "generate static pages", route: prerender[1] }
  } else if (/Failed to compile/.test(text)) {
    failure = { stage: "compile", route: null }
  } else if (!/Compiled successfully/.test(text)) {
    failure = { stage: "before compile", route: null }
  }
  return {
    compiled: /Compiled successfully/.test(text),
    generatedPages: pages ? Number(pages[1]) : 0,
    totalPages: pages ? Number(pages[2]) : 0,
    failure,
  }
}

async function prerenderedRoutes() {
  try {
    const manifest = JSON.parse(
      await readFile(join(storefrontDir, ".next/prerender-manifest.json"), "utf8")
    )
    return Object.keys(manifest.routes ?? {})
  } catch {
    return []
  }
}

async function buildStorefront(name, env) {
  await rm(join(storefrontDir, ".next"), { recursive: true, force: true })
  const log = join(outputDir, `${name}.log`)
  const status = await run("pnpm", ["--filter", "@b2b-starter/storefront", "build"], {
    cwd: root,
    env: {
      ...inherited,
      NEXT_TELEMETRY_DISABLED: "1",
      MEDUSA_BACKEND_URL: env.NEXT_PUBLIC_MEDUSA_BACKEND_URL,
      ...env,
    },
    log,
  })
  const analysis = analyzeBuildLog(await readFile(log, "utf8"))
  const routes = status === 0 ? await prerenderedRoutes() : []
  return {
    name,
    status,
    log,
    ...analysis,
    failure: status === 0 ? null : analysis.failure ?? { stage: "unknown", route: null },
    productPages: routes.filter((route) => /\/products\/[^/]+$/.test(route)).length,
  }
}

// Start an HTTP server that answers every request as the Store admission gate
// does when it is full, and records the requests it gets.
async function startRefusingApi() {
  const requests = []
  const server = createHttpServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    response.writeHead(503, { "content-type": "application/json", "retry-after": "1" })
    response.end(
      JSON.stringify({ type: "not_allowed", message: "The server is busy. Try again in a moment." })
    )
  })
  await new Promise((done, fail) => {
    server.once("error", fail)
    server.listen(0, "127.0.0.1", done)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () => new Promise((done) => server.close(() => done())),
  }
}

// Escape text as React does in HTML.
function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#x27;")
}

// Start an HTTP proxy to the API that records `METHOD /path` of each request,
// so the check can count the requests that the storefront server sends.
async function startCountingProxy(target) {
  const upstream = new URL(target)
  let routes = []
  const server = createHttpServer((request, response) => {
    routes.push(`${request.method} ${new URL(request.url, upstream).pathname}`)
    const forwarded = httpRequest(
      {
        host: upstream.hostname,
        port: upstream.port,
        method: request.method,
        path: request.url,
        headers: { ...request.headers, host: upstream.host },
      },
      (answer) => {
        response.writeHead(answer.statusCode ?? 502, answer.headers)
        answer.pipe(response)
      }
    )
    forwarded.on("error", (error) => {
      response.writeHead(502)
      response.end(String(error))
    })
    request.pipe(forwarded)
  })
  await new Promise((done, fail) => {
    server.once("error", fail)
    server.listen(0, "127.0.0.1", done)
  })
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    reset: async () => {
      routes = []
    },
    routes: async () => [...routes],
    close: () => new Promise((done) => server.close(() => done())),
  }
}

// Start the last storefront build with `next start` on `port`.
async function startStorefront(env, port) {
  const url = `http://127.0.0.1:${port}`
  const log = createWriteStream(join(outputDir, "storefront-start.log"))
  const server = start(
    join(storefrontDir, "node_modules/.bin/next"),
    ["start", "-p", String(port)],
    {
      cwd: storefrontDir,
      env: {
        ...inherited,
        NEXT_TELEMETRY_DISABLED: "1",
        MEDUSA_BACKEND_URL: env.NEXT_PUBLIC_MEDUSA_BACKEND_URL,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }
  )
  server.stdout.pipe(log)
  server.stderr.pipe(log)
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) {
      throw new Error(`The storefront exited with status ${server.exitCode} before it started.`)
    }
    try {
      await fetch(url)
      return { url, server }
    } catch {
      await delay(500)
    }
  }
  throw new Error("The storefront did not start within 60 seconds.")
}

// Request a product page two times and return the result of each response.
async function checkProductPage(url, path, title) {
  const responses = []
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = performance.now()
    const response = await fetch(`${url}${path}`)
    const html = await response.text()
    responses.push({
      status: response.status,
      cache: response.headers.get("x-nextjs-cache"),
      hasTitle: html.includes(escapeHtml(title)),
      milliseconds: Math.round(performance.now() - started),
    })
  }
  return { path, responses }
}

async function seededProduct(url, key) {
  const response = await fetch(`${url}/store/products?fields=handle,title&limit=1`, {
    headers: { "x-publishable-api-key": key },
  })
  if (!response.ok) throw new Error(`Listing products failed with HTTP ${response.status}.`)
  const { products } = await response.json()
  if (!products?.length) throw new Error("The seed did not create a product.")
  return products[0]
}

async function waitForHealth(url, api) {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (api.exitCode !== null) {
      throw new Error(`The API exited with status ${api.exitCode} before it became healthy.`)
    }
    try {
      const response = await fetch(`${url}/health`)
      if (response.ok) return
    } catch {
      // The API is not listening yet.
    }
    await delay(500)
  }
  throw new Error("The API did not become healthy within 120 seconds.")
}

async function adminToken(url, email, password) {
  const login = await fetch(`${url}/auth/user/emailpass`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  })
  if (!login.ok) throw new Error(`Admin login failed with HTTP ${login.status}.`)
  return (await login.json()).token
}

async function publishableKey(url, token) {
  const response = await fetch(`${url}/admin/api-keys?type=publishable&limit=1`, {
    headers: { authorization: `Bearer ${token}` },
  })
  if (!response.ok) throw new Error(`Listing API keys failed with HTTP ${response.status}.`)
  const { api_keys: keys } = await response.json()
  if (!keys?.length) throw new Error("The seed did not create a publishable API key.")
  return keys[0].token
}

function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve()
  }
  const signalGroup = (signal) => {
    try {
      process.kill(-child.pid, signal)
    } catch {
      child.kill(signal)
    }
  }
  return new Promise((done) => {
    const timer = setTimeout(() => signalGroup("SIGKILL"), 10_000)
    child.once("exit", () => {
      clearTimeout(timer)
      done()
    })
    signalGroup("SIGTERM")
  })
}

const results = []
const errors = []
let refusedRequests = null
let productPage = null
let catalogCache = null
let databaseCreation = null
let cleanup

// Stop every child process, drop the database the check created and remove
// the temporary copy. Run it once, after the checks or on an interrupt.
function cleanUp() {
  cleanup ??= (async () => {
    await Promise.all([...children].map(stop))
    if (databaseCreation) {
      try {
        await databaseCreation.catch(() => {})
        await withDatabaseServer((client) =>
          client.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
        )
      } catch (error) {
        errors.push(
          `Dropping the check database ${databaseName} failed: ${
            error instanceof Error ? error.message : String(error)
          }`
        )
      }
    }
    await rm(root, { recursive: true, force: true })
  })()
  return cleanup
}

for (const [signal, status] of [
  ["SIGINT", 130],
  ["SIGTERM", 143],
  ["SIGHUP", 129],
]) {
  process.once(signal, async () => {
    interrupted = signal
    console.error(`Interrupted by ${signal}. Cleaning up.`)
    await cleanUp()
    for (const error of errors) console.error(`FAIL: ${error}`)
    process.exit(status)
  })
}

try {
  await copyCheckout()
  await step("workspace-install", "pnpm", ["install", "--frozen-lockfile"], {
    cwd: root,
    env: inherited,
  })

  // 1. API unavailable: point the build at a port where nothing listens.
  const unusedPort = await freePort()
  results.push(
    await buildStorefront("storefront-api-unavailable", {
      NEXT_PUBLIC_MEDUSA_BACKEND_URL: `http://127.0.0.1:${unusedPort}`,
      NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_unavailable_api_check",
      NEXT_PUBLIC_DEFAULT_REGION: region,
      NEXT_PUBLIC_BASE_URL: baseUrl,
    })
  )

  // 2. API refuses every request with HTTP 503, as a busy production API does.
  const refusingApi = await startRefusingApi()
  try {
    results.push(
      await buildStorefront("storefront-api-refusing", {
        NEXT_PUBLIC_MEDUSA_BACKEND_URL: refusingApi.url,
        NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_refusing_api_check",
        NEXT_PUBLIC_DEFAULT_REGION: region,
        NEXT_PUBLIC_BASE_URL: baseUrl,
      })
    )
  } finally {
    await refusingApi.close()
  }
  refusedRequests = refusingApi.requests

  // 3. Seeded API available.
  ensureNotInterrupted()
  databaseCreation = withDatabaseServer((client) =>
    client.query(`CREATE DATABASE "${databaseName}"`)
  )
  await databaseCreation
  await step("backend-migrate", medusaBin, ["db:migrate"], { cwd: backendDir, env: backendEnv })
  await step("backend-build", "pnpm", ["--filter", "@b2b-starter/backend", "build"], {
    cwd: root,
    env: backendEnv,
  })
  const email = `build-check-${randomBytes(6).toString("hex")}@example.com`
  const password = randomBytes(24).toString("hex")
  await step("backend-admin-user", medusaBin, ["user", "-e", email, "-p", password], {
    cwd: backendDir,
    env: backendEnv,
  })

  // The storefront port is chosen now, so the API knows where to send the
  // catalog revalidation (STOREFRONT_REVALIDATE_URL).
  const storefrontPort = await freePort()
  const revalidateSecret = randomBytes(32).toString("hex")
  const apiPort = await freePort()
  const apiUrl = `http://localhost:${apiPort}`
  const apiLog = createWriteStream(join(outputDir, "backend-start.log"))
  const api = start(medusaBin, ["start", "--port", String(apiPort)], {
    cwd: join(backendDir, ".medusa/server"),
    env: {
      ...backendEnv,
      NODE_ENV: "production",
      STOREFRONT_REVALIDATE_URL: `http://localhost:${storefrontPort}/api/revalidate`,
      STOREFRONT_REVALIDATE_SECRET: revalidateSecret,
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const apiFailed = new Promise((_, fail) => api.once("error", fail))
  apiFailed.catch(() => {})
  api.stdout.pipe(apiLog)
  api.stderr.pipe(apiLog)
  await Promise.race([waitForHealth(apiUrl, api), apiFailed])

  const token = await adminToken(apiUrl, email, password)
  const availableEnv = {
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: apiUrl,
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: await publishableKey(apiUrl, token),
    NEXT_PUBLIC_DEFAULT_REGION: region,
    NEXT_PUBLIC_BASE_URL: baseUrl,
  }
  const available = await buildStorefront("storefront-api-available", availableEnv)
  results.push(available)
  if (available.status === 0) {
    const proxy = await startCountingProxy(apiUrl)
    let storefront = null
    try {
      storefront = await startStorefront(
        {
          ...availableEnv,
          MEDUSA_BACKEND_URL: proxy.url,
          REVALIDATE_SECRET: revalidateSecret,
        },
        storefrontPort
      )
      const product = await seededProduct(apiUrl, availableEnv.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY)
      productPage = await checkProductPage(
        storefront.url,
        `/${region}/products/${product.handle}`,
        product.title
      )
      catalogCache = await runCatalogCacheScenario({
        apiUrl,
        siteUrl: storefront.url,
        publishableKey: availableEnv.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY,
        adminToken: token,
        country: region,
        proxy,
        log: (line) => console.log(`catalog cache: ${line}`),
      })
    } finally {
      if (storefront) await stop(storefront.server)
      await proxy.close()
    }
  }
} catch (error) {
  errors.push(error instanceof Error ? error.message : String(error))
} finally {
  await cleanUp()
}

for (const result of results) {
  if (result.status !== 0) {
    const where = result.failure.route ? ` for ${result.failure.route}` : ""
    errors.push(
      `${result.name} exited with status ${result.status} at stage "${result.failure.stage}"${where}.`
    )
  }
}
if (refusedRequests?.length) {
  errors.push(
    `storefront-api-refusing sent ${refusedRequests.length} requests to the API during the build, ` +
      `for example ${refusedRequests[0]}. The build must not read the API.`
  )
}
for (const result of results) {
  if (result.status === 0 && result.productPages > 0) {
    errors.push(
      `${result.name} prerendered ${result.productPages} product pages. ` +
        "Product pages must render on demand, not from the API at build time."
    )
  }
}
if (productPage) {
  const [first, second] = productPage.responses
  if (first.status !== 200 || !first.hasTitle) {
    errors.push(
      `${productPage.path} answered HTTP ${first.status} to the first request` +
        `${first.hasTitle ? "" : " without the product title"}.`
    )
  }
  if (second.status !== 200 || second.cache !== "HIT") {
    errors.push(
      `${productPage.path} answered HTTP ${second.status} with x-nextjs-cache ` +
        `${second.cache ?? "missing"} to the second request. It must come from the cache.`
    )
  }
}

console.log("Storefront build regression check")
for (const result of results) {
  const where = result.failure
    ? `, failed at "${result.failure.stage}"${result.failure.route ? ` for ${result.failure.route}` : ""}`
    : ""
  console.log(
    `- ${result.name}: exit ${result.status}, ${result.generatedPages}/${result.totalPages} pages, ` +
      `${result.productPages} product pages${where}. Log: ${result.log}`
  )
}
await writeFile(
  join(outputDir, "summary.json"),
  `${JSON.stringify({ region, results, refusedRequests, productPage, catalogCache, errors }, null, 2)}\n`
)
if (refusedRequests) {
  console.log(`- requests to the refusing API during its build: ${refusedRequests.length}`)
}
if (productPage) {
  for (const [index, response] of productPage.responses.entries()) {
    console.log(
      `- ${productPage.path} request ${index + 1}: HTTP ${response.status}, ` +
        `x-nextjs-cache ${response.cache ?? "missing"}, ${response.milliseconds} ms`
    )
  }
}
if (catalogCache) {
  console.log(
    `- catalog cache: isolation in ${catalogCache.views.length} views, ` +
      `freshness in ms ${JSON.stringify(catalogCache.freshness)}, ` +
      `requests of repeated search views ${JSON.stringify(catalogCache.requests)}`
  )
}
console.log(`Summary: ${join(outputDir, "summary.json")}`)

if (errors.length) {
  for (const error of errors) console.error(`FAIL: ${error}`)
  process.exit(1)
}
console.log(
  "PASS: the storefront builds succeeded without reading the API, product pages render on demand, " +
    "and the shared catalog cache keeps prices apart and fresh."
)
