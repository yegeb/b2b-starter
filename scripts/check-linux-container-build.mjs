// Linux container build networking check.
//
// The check runs the Linux path of docs/local-container-preview.md on a Linux
// Docker engine:
//   1. Start a disposable PostgreSQL container and a password-protected Redis
//      container on a new Docker network.
//   2. Build the release backend image with scripts/build-release-images.mjs,
//      migrate and seed the database with the release job command
//      (`medusa db:migrate`), create an Admin user (`medusa user`), and start
//      the API (`MEDUSA_WORKER_MODE=server`) with its ports published only on
//      host loopback (127.0.0.1). Start the local proxy of the guide
//      (docs/local-container-preview.nginx.conf) in the network of the API.
//      Start the worker (`MEDUSA_WORKER_MODE=worker`) from the same image.
//      Both run the production start command of the image. The API serves
//      `/health` and the Admin at `/app`. The worker serves `/health` and not
//      `/app`.
//   3. Sign in to the Admin API through the proxy. The API must set a Secure,
//      HttpOnly session cookie, and the cookie alone must read the Admin user.
//      A request straight to the API port, without the proxy, must not get
//      the cookie: this is why the guide puts the proxy in front of the API.
//   4. Build the release storefront image with `--network host` against the
//      loopback proxy URL, as the documentation tells Linux users to do.
//   5. Confirm that the build reached the API: the image must contain a
//      prerendered page for each seeded product. The storefront build succeeds
//      without the API and renders the pages on demand, so a successful build
//      alone does not prove that the build network works.
//   6. Start the storefront container and confirm that it serves a seeded
//      product page and a sitemap that lists it.
//   7. Run the catalog browser check (scripts/verify-local-preview.mjs) against
//      the storefront container: the store lists the eight seeded products and
//      the Laptops filter narrows the list to the laptop. The browser uses the
//      public localhost URLs, as a person who opens the preview does.
//
//   8. Check that both images run as the node user, that the node user can
//      write the Next.js cache (.next/cache) in the storefront image, and that
//      the API and the worker exit with status 0 within 10 seconds of
//      `docker stop --time 10`.
//
// Requirements:
//   - Linux, with a Docker engine that runs on this host. Host loopback must be
//     the loopback of the engine, so Docker Desktop is not supported.
//   - Access to Docker Hub and the package registry.
//   - The repository dependencies (`pnpm install --frozen-lockfile`) and the
//     Playwright browser
//     (`pnpm --filter @b2b-starter/e2e exec playwright install chromium`) for
//     step 7.
//
// Optional:
//   - CONTAINER_CHECK_OUTPUT_DIR: directory for logs and summary.json.
//
// The check generates all passwords and secrets when it starts. It names every
// container, network and image with a random `b2b-lbc-<id>` prefix. When it
// ends, also on failure or on SIGINT, SIGTERM or SIGHUP, it removes only those
// containers, the network and the two images. It leaves the shared Docker
// build cache and the pulled base and proxy images in place. summary.json records the
// digest and size of both images.

import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const outputDir = process.env.CONTAINER_CHECK_OUTPUT_DIR
  ? resolve(process.env.CONTAINER_CHECK_OUTPUT_DIR)
  : await mkdtemp(join(tmpdir(), "linux-container-build-check-"))
await mkdir(outputDir, { recursive: true })

const id = randomBytes(4).toString("hex")
const prefix = `b2b-lbc-${id}`
const names = {
  network: `${prefix}-net`,
  database: `${prefix}-db`,
  redis: `${prefix}-redis`,
  api: `${prefix}-api`,
  proxy: `${prefix}-proxy`,
  worker: `${prefix}-worker`,
  storefront: `${prefix}-storefront`,
  migrate: `${prefix}-migrate`,
  adminUser: `${prefix}-admin-user`,
  manifest: `${prefix}-manifest`,
  cacheCheck: `${prefix}-cache-check`,
  backendImage: `${prefix}/backend:check`,
  storefrontImage: `${prefix}/storefront:check`,
}
const region = "gb"
const secret = () => randomBytes(24).toString("hex")
const database = { user: "check", password: secret(), name: "medusa_check" }
const redisPassword = secret()
const backendSecrets = {
  DATABASE_URL: `postgres://${database.user}:${database.password}@${names.database}:5432/${database.name}?sslmode=disable`,
  JWT_SECRET: secret(),
  COOKIE_SECRET: secret(),
}
// The API and the worker share Redis. The migration job runs without it, as
// the release job does (see docs/project/implementation-plan/02-runtime.md).
const runtimeSecrets = {
  ...backendSecrets,
  REDIS_URL: `redis://:${redisPassword}@${names.redis}:6379`,
}
const admin = { ADMIN_EMAIL: `admin-${id}@check.local`, ADMIN_PASSWORD: secret() }
// The proxy of docs/local-container-preview.md. It listens on this port in the
// network of the API container and forwards X-Forwarded-Proto: https.
const proxyConfig = join(checkout, "docs", "local-container-preview.nginx.conf")
const proxyImage = "nginx:1.27.4-alpine"
const proxyContainerPort = 9080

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

// Run a docker command. Secrets go in `env` and reach the containers through
// `-e NAME` arguments, so they do not appear on the command line. Return the
// exit status and the output, and append the output to `log` when given.
function docker(args, { env = {}, log, allowInterrupted = false } = {}) {
  if (!allowInterrupted) ensureNotInterrupted()
  return new Promise((done, fail) => {
    const child = spawn("docker", args, {
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    children.add(child)
    const stream = log ? createWriteStream(log, { flags: "a" }) : null
    stream?.write(`$ docker ${args.join(" ")}\n`)
    const chunks = []
    for (const output of [child.stdout, child.stderr]) {
      output.on("data", (chunk) => {
        chunks.push(chunk)
        stream?.write(chunk)
      })
    }
    child.once("error", (error) => {
      children.delete(child)
      stream?.end()
      fail(error)
    })
    child.once("close", (code, signal) => {
      children.delete(child)
      const status = code ?? (signal ? 128 : 1)
      const output = Buffer.concat(chunks).toString("utf8")
      if (stream) stream.end(() => done({ status, output }))
      else done({ status, output })
    })
  })
}

async function step(name, args, options = {}) {
  const log = join(outputDir, `${name}.log`)
  const result = await docker(args, { ...options, log })
  if (result.status !== 0) {
    throw new Error(`${name} exited with status ${result.status}. See ${log}.`)
  }
  return result.output
}

// Resources the check created or tried to create. Cleanup removes only these.
const created = { containers: [], network: false, images: [] }

async function ensureLinuxEngine() {
  if (process.platform !== "linux") {
    throw new Error(
      `This check needs Linux with a local Docker engine. This host runs ${process.platform}.`
    )
  }
  const { status, output } = await docker([
    "info",
    "--format",
    "{{.OSType}}|{{.OperatingSystem}}",
  ])
  if (status !== 0) {
    throw new Error(`docker info exited with status ${status}: ${output.trim()}`)
  }
  const [osType, operatingSystem] = output.trim().split("|")
  if (osType !== "linux" || /Docker Desktop/i.test(operatingSystem)) {
    throw new Error(
      `This check needs a Linux Docker engine on this host, not "${operatingSystem}" (${osType}).`
    )
  }
  return operatingSystem
}

async function waitForDatabase() {
  for (let attempt = 0; attempt < 120; attempt++) {
    ensureNotInterrupted()
    // Check over TCP: the image's initialization server listens only on the
    // Unix socket, so a TCP response means the final server is running.
    const { status } = await docker([
      "exec",
      names.database,
      "pg_isready",
      "-h",
      "127.0.0.1",
      "-U",
      database.user,
      "-d",
      database.name,
    ])
    if (status === 0) return
    await delay(1000)
  }
  throw new Error("PostgreSQL did not become ready within 120 seconds.")
}

async function containerRunning(name) {
  const { status, output } = await docker([
    "inspect",
    "--format",
    "{{.State.Running}}",
    name,
  ])
  return status === 0 && output.trim() === "true"
}

// Wait until `check` returns a value, while the container keeps running.
async function waitForContainer(name, description, timeoutMs, check) {
  const deadline = Date.now() + timeoutMs
  let lastError = null
  while (Date.now() < deadline) {
    ensureNotInterrupted()
    if (!(await containerRunning(name))) {
      throw new Error(`The ${description} container stopped. See ${name}.log.`)
    }
    try {
      const result = await check()
      if (result) return result
    } catch (error) {
      lastError = error
    }
    await delay(2000)
  }
  throw new Error(
    `The ${description} did not respond within ${timeoutMs / 1000} seconds` +
      (lastError ? `: ${lastError.message}` : ".")
  )
}

// The host port that Docker published for a container port. The check fails
// unless Docker published it on 127.0.0.1 only.
async function loopbackPort(name, containerPort) {
  const output = await step(`${name}-port`, ["port", name, `${containerPort}/tcp`])
  const bindings = output.trim().split("\n").filter(Boolean)
  const match = bindings.length === 1 && bindings[0].match(/^127\.0\.0\.1:(\d+)$/)
  if (!match) {
    throw new Error(
      `${name} must publish port ${containerPort} only on 127.0.0.1, not on: ${bindings.join(", ")}`
    )
  }
  return Number(match[1])
}

async function publishableKey() {
  const output = await step("publishable-key", [
    "exec",
    names.database,
    "psql",
    "-U",
    database.user,
    "-d",
    database.name,
    "-t",
    "-A",
    "-c",
    "SELECT token FROM api_key WHERE type = 'publishable' AND revoked_at IS NULL AND deleted_at IS NULL LIMIT 1",
  ])
  const key = output.trim()
  if (!/^pk_\w+$/.test(key)) {
    throw new Error("The seed did not create a publishable API key.")
  }
  return key
}

async function seededProducts(apiUrl, key) {
  const response = await fetch(`${apiUrl}/store/products?fields=handle,title&limit=100`, {
    headers: { "x-publishable-api-key": key },
  })
  if (!response.ok) {
    throw new Error(`Listing the seeded products failed with HTTP ${response.status}.`)
  }
  const { products } = await response.json()
  if (!products?.length) throw new Error("The seed did not create any products.")
  return products
}

// The session cookie in the Set-Cookie headers of a response: its name=value
// pair and its attribute names in lower case, or null.
function sessionCookie(response) {
  for (const header of response.headers.getSetCookie()) {
    const [pair, ...attributes] = header.split(";").map((part) => part.trim())
    if (pair.startsWith("connect.sid=")) {
      return {
        pair,
        attributes: attributes.map((attribute) => attribute.split("=")[0].toLowerCase()),
      }
    }
  }
  return null
}

// Sign in to the Admin API at `proxyUrl` as the Admin user of the check. Open
// a session at `sessionUrl` with the bearer token, and return the session
// cookie of that response. The token and cookie are not logged.
async function adminSession(proxyUrl, sessionUrl) {
  const login = await fetch(`${proxyUrl}/auth/user/emailpass`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: admin.ADMIN_EMAIL, password: admin.ADMIN_PASSWORD }),
  })
  if (!login.ok) throw new Error(`The Admin sign-in returned HTTP ${login.status}.`)
  const { token } = await login.json()
  const session = await fetch(`${sessionUrl}/auth/session`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
  })
  if (!session.ok) {
    throw new Error(`Opening the Admin session returned HTTP ${session.status}.`)
  }
  return sessionCookie(session)
}

async function prerenderedRoutes() {
  created.containers.push(names.manifest)
  const output = await step("storefront-prerender-manifest", [
    "run",
    "--rm",
    "--name",
    names.manifest,
    "--network",
    "none",
    names.storefrontImage,
    "cat",
    ".next/prerender-manifest.json",
  ])
  const json = output.slice(output.indexOf("{"))
  return Object.keys(JSON.parse(json).routes ?? {})
}

// Run a Node script of this repository and keep its output in `log`.
function runScript(script, args, env, log, description) {
  ensureNotInterrupted()
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [join(checkout, "scripts", script), ...args], {
      cwd: checkout,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    })
    children.add(child)
    const stream = createWriteStream(log)
    child.stdout.pipe(stream, { end: false })
    child.stderr.pipe(stream, { end: false })
    child.once("error", (error) => {
      children.delete(child)
      stream.end()
      fail(error)
    })
    child.once("close", (code) => {
      children.delete(child)
      stream.end(() => {
        if (code === 0) done()
        else fail(new Error(`The ${description} failed with status ${code}. See ${log}.`))
      })
    })
  })
}

// Build one release image with scripts/build-release-images.mjs, under the
// local name of this check, and return its recorded digest and size.
async function releaseImage(target, buildEnv = {}) {
  const dir = join(outputDir, `${target}-image`)
  await runScript(
    "build-release-images.mjs",
    [target],
    {
      ...buildEnv,
      RELEASE_REGISTRY: prefix,
      RELEASE_TAG: "check",
      RELEASE_PLATFORM: "linux/amd64",
      RELEASE_OUTPUT_DIR: dir,
    },
    join(outputDir, `${target}-image.log`),
    `${target} image build`
  )
  const { images } = JSON.parse(await readFile(join(dir, "release-images.json"), "utf8"))
  return images[0]
}

// Run the catalog browser check against the running preview and keep its
// output in the check's log directory.
function catalogBrowserCheck(previewUrl) {
  return runScript(
    "verify-local-preview.mjs",
    [],
    { PREVIEW_URL: previewUrl },
    join(outputDir, "catalog-browser-check.log"),
    "catalog browser check"
  )
}

async function saveLogs(name) {
  const { output } = await docker(["logs", name], { allowInterrupted: true })
  await writeFile(join(outputDir, `${name}.log`), output)
}

const summary = { engine: null, steps: [], errors: [] }
const record = (name, details = {}) => summary.steps.push({ name, ...details })
let cleanup

// Save the container logs, then remove the containers, network and images the
// check created. Run it once, after the check or on an interrupt.
function cleanUp() {
  cleanup ??= (async () => {
    for (const child of children) child.kill("SIGTERM")
    for (const name of created.containers) {
      await saveLogs(name).catch(() => {})
    }
    // Remove the containers in reverse order, so the proxy goes before the
    // API container whose network it shares.
    const removals = [
      ...created.containers.toReversed().map((name) => ["rm", "--force", "--volumes", name]),
      ...(created.network ? [["network", "rm", names.network]] : []),
      ...created.images.map((image) => ["image", "rm", "--force", image]),
    ]
    for (const args of removals) {
      const { status, output } = await docker(args, { allowInterrupted: true }).catch(
        (error) => ({ status: 1, output: error.message })
      )
      // A resource that a failed command did not create is already absent.
      if (status !== 0 && !/no such|not found/i.test(output)) {
        summary.errors.push(`docker ${args.join(" ")} failed: ${output.trim()}`)
      }
    }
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
    for (const error of summary.errors) console.error(`FAIL: ${error}`)
    process.exit(status)
  })
}

try {
  summary.engine = await ensureLinuxEngine()

  // 1. Disposable database and Redis on an isolated network.
  created.network = true
  await step("network-create", ["network", "create", names.network])
  created.containers.push(names.database)
  await step("database-start", [
    "run",
    "--detach",
    "--name",
    names.database,
    "--network",
    names.network,
    "--env",
    "POSTGRES_USER",
    "--env",
    "POSTGRES_PASSWORD",
    "--env",
    "POSTGRES_DB",
    "postgres:16-alpine",
  ], {
    env: {
      POSTGRES_USER: database.user,
      POSTGRES_PASSWORD: database.password,
      POSTGRES_DB: database.name,
    },
  })
  created.containers.push(names.redis)
  await step("redis-start", [
    "run",
    "--detach",
    "--name",
    names.redis,
    "--network",
    names.network,
    "--env",
    "REDIS_PASSWORD",
    "redis:7-alpine",
    "sh",
    "-c",
    'exec redis-server --requirepass "$REDIS_PASSWORD"',
  ], { env: { REDIS_PASSWORD: redisPassword } })

  // 2. Release backend image, release migration job with the initial seed,
  // then the API and the worker from the same image.
  created.images.push(names.backendImage)
  const backendImage = await releaseImage("backend")
  if (backendImage?.image !== names.backendImage) {
    throw new Error(`The backend build did not produce ${names.backendImage}.`)
  }
  record("backend-image", backendImage)
  await waitForDatabase()
  const backendEnv = ["--env", "DATABASE_URL", "--env", "JWT_SECRET", "--env", "COOKIE_SECRET"]
  const runtimeEnv = [...backendEnv, "--env", "REDIS_URL"]
  created.containers.push(names.migrate)
  await step("backend-migrate", [
    "run",
    "--rm",
    "--name",
    names.migrate,
    "--network",
    names.network,
    ...backendEnv,
    names.backendImage,
    "medusa",
    "db:migrate",
  ], { env: backendSecrets })
  const key = await publishableKey()
  created.containers.push(names.adminUser)
  await step("admin-user", [
    "run",
    "--rm",
    "--name",
    names.adminUser,
    "--network",
    names.network,
    ...backendEnv,
    "--env",
    "ADMIN_EMAIL",
    "--env",
    "ADMIN_PASSWORD",
    names.backendImage,
    "sh",
    "-c",
    'exec medusa user -e "$ADMIN_EMAIL" -p "$ADMIN_PASSWORD"',
  ], { env: { ...backendSecrets, ...admin } })

  const apiPort = await freePort()
  const proxyPort = await freePort()
  const workerPort = await freePort()
  const storefrontPort = await freePort()
  // The browser and the storefront build reach the API through the proxy, as
  // in the guide.
  const browserApiUrl = `http://localhost:${proxyPort}`
  const storefrontUrl = `http://localhost:${storefrontPort}`
  const cors = [
    "--env",
    `STORE_CORS=${storefrontUrl}`,
    "--env",
    `ADMIN_CORS=${browserApiUrl}`,
    "--env",
    `AUTH_CORS=${storefrontUrl},${browserApiUrl}`,
  ]
  created.containers.push(names.api)
  await step("backend-start", [
    "run",
    "--detach",
    "--name",
    names.api,
    "--network",
    names.network,
    "--publish",
    `127.0.0.1:${apiPort}:9000`,
    "--publish",
    `127.0.0.1:${proxyPort}:${proxyContainerPort}`,
    "--env",
    "MEDUSA_WORKER_MODE=server",
    ...runtimeEnv,
    ...cors,
    names.backendImage,
  ], { env: runtimeSecrets })
  created.containers.push(names.proxy)
  await step("proxy-start", [
    "run",
    "--detach",
    "--name",
    names.proxy,
    "--network",
    `container:${names.api}`,
    "--volume",
    `${proxyConfig}:/etc/nginx/nginx.conf:ro`,
    proxyImage,
  ])
  created.containers.push(names.worker)
  await step("worker-start", [
    "run",
    "--detach",
    "--name",
    names.worker,
    "--network",
    names.network,
    "--publish",
    `127.0.0.1:${workerPort}:9000`,
    "--env",
    "MEDUSA_WORKER_MODE=worker",
    ...runtimeEnv,
    ...cors,
    names.backendImage,
  ], { env: runtimeSecrets })
  if ((await loopbackPort(names.api, 9000)) !== apiPort) {
    throw new Error(`${names.api} is not published on 127.0.0.1:${apiPort}.`)
  }
  if ((await loopbackPort(names.api, proxyContainerPort)) !== proxyPort) {
    throw new Error(`${names.api} does not publish the proxy on 127.0.0.1:${proxyPort}.`)
  }
  if ((await loopbackPort(names.worker, 9000)) !== workerPort) {
    throw new Error(`${names.worker} is not published on 127.0.0.1:${workerPort}.`)
  }
  const apiUrl = `http://127.0.0.1:${apiPort}`
  const proxyUrl = `http://127.0.0.1:${proxyPort}`
  const workerUrl = `http://127.0.0.1:${workerPort}`
  const ok = async (url) => (await fetch(url)).ok
  await waitForContainer(names.api, "backend", 180_000, () => ok(`${apiUrl}/health`))
  await waitForContainer(names.proxy, "proxy", 60_000, () => ok(`${proxyUrl}/health`))
  await waitForContainer(names.worker, "worker", 180_000, () => ok(`${workerUrl}/health`))
  const status = async (url) => (await fetch(url, { redirect: "manual" })).status
  const roles = {
    apiAdmin: await status(`${apiUrl}/app`),
    proxyAdmin: await status(`${proxyUrl}/app`),
    workerAdmin: await status(`${workerUrl}/app`),
    workerStore: await status(`${workerUrl}/store/regions`),
  }
  const products = await seededProducts(apiUrl, key)
  record("backend", {
    published: `127.0.0.1:${apiPort}`,
    worker: `127.0.0.1:${workerPort}`,
    roles,
    products: products.length,
  })
  if (roles.apiAdmin !== 200 || roles.proxyAdmin !== 200) {
    throw new Error(
      `The API returned HTTP ${roles.apiAdmin} for /app and HTTP ` +
        `${roles.proxyAdmin} through the proxy, not 200.`
    )
  }
  if (roles.workerAdmin !== 404 || roles.workerStore !== 404) {
    throw new Error("The worker must serve only /health, not /app or /store/regions.")
  }

  // 3. The Admin keeps its session through the proxy. In production mode the
  // session cookie is Secure, and the API sets it only for a request that
  // arrives over HTTPS, so a request straight to the API gets no cookie.
  const proxied = await adminSession(proxyUrl, proxyUrl)
  const direct = await adminSession(proxyUrl, apiUrl)
  const me = proxied
    ? await fetch(`${proxyUrl}/admin/users/me`, { headers: { cookie: proxied.pair } })
    : null
  const meEmail = me?.ok ? (await me.json()).user?.email : null
  record("admin-session", {
    proxyCookieAttributes: proxied?.attributes ?? null,
    cookieReadsUser: me?.status ?? null,
    directCookie: direct !== null,
  })
  if (!proxied) throw new Error("The API set no Admin session cookie through the proxy.")
  if (!proxied.attributes.includes("secure") || !proxied.attributes.includes("httponly")) {
    throw new Error(
      `The Admin session cookie is not Secure and HttpOnly: ${proxied.attributes.join(", ")}.`
    )
  }
  if (meEmail !== admin.ADMIN_EMAIL) {
    throw new Error(`The session cookie alone did not read the Admin user: HTTP ${me?.status}.`)
  }
  if (direct) {
    throw new Error("The API set the Secure session cookie for a plain HTTP request.")
  }

  // 4. Release storefront image built on the host network against the
  // loopback proxy URL.
  created.images.push(names.storefrontImage)
  const storefrontImage = await releaseImage("storefront", {
    RELEASE_BUILD_NETWORK: "host",
    MEDUSA_BACKEND_URL: proxyUrl,
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: browserApiUrl,
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: key,
    NEXT_PUBLIC_DEFAULT_REGION: region,
    NEXT_PUBLIC_BASE_URL: storefrontUrl,
  })
  if (storefrontImage?.image !== names.storefrontImage) {
    throw new Error(`The storefront build did not produce ${names.storefrontImage}.`)
  }
  record("storefront-image", storefrontImage)

  // 5. The build must have reached the API and prerendered every product.
  const { staticPathFailures } = storefrontImage
  const routes = await prerenderedRoutes()
  const productRoutes = routes.filter((route) => route.startsWith(`/${region}/products/`))
  const missing = products.filter(
    (product) => !routes.includes(`/${region}/products/${product.handle}`)
  )
  record("storefront-prerender", {
    network: "host",
    buildBackend: proxyUrl,
    staticPathFailures,
    prerenderedProductPages: productRoutes.length,
    missingProductPages: missing.map((product) => product.handle),
  })
  if (staticPathFailures.length) {
    throw new Error(
      `The storefront build could not reach the API for: ${staticPathFailures.join(", ")}.`
    )
  }
  if (missing.length) {
    throw new Error(
      `The storefront image has no prerendered page for ${missing.length} of ` +
        `${products.length} seeded products.`
    )
  }

  // 6. The storefront container serves a seeded product page.
  created.containers.push(names.storefront)
  await step("storefront-start", [
    "run",
    "--detach",
    "--name",
    names.storefront,
    "--network",
    names.network,
    "--publish",
    `127.0.0.1:${storefrontPort}:8000`,
    "--env",
    `MEDUSA_BACKEND_URL=http://${names.api}:9000`,
    "--env",
    "REVALIDATE_SECRET",
    names.storefrontImage,
  ], { env: { REVALIDATE_SECRET: secret() } })
  const laptop = products.find((product) => /Ultra-Slim AI Laptop/.test(product.title))
  if (!laptop) throw new Error("The seed did not create the Ultra-Slim AI Laptop.")
  const pageUrl = `http://127.0.0.1:${storefrontPort}/${region}/products/${laptop.handle}`
  const page = await waitForContainer(names.storefront, "storefront", 120_000, async () => {
    const response = await fetch(pageUrl, { redirect: "manual" })
    if (response.status >= 500) return null
    return {
      status: response.status,
      cache: response.headers.get("x-nextjs-cache"),
      html: await response.text(),
    }
  })
  record("storefront-response", { url: pageUrl, status: page.status, cache: page.cache })
  if (page.status !== 200) {
    throw new Error(`${pageUrl} returned HTTP ${page.status}, not 200.`)
  }
  if (!page.html.includes("Ultra-Slim AI Laptop")) {
    throw new Error(`${pageUrl} does not show the seeded Ultra-Slim AI Laptop.`)
  }

  // The sitemap renders on each request and lists the seeded products.
  const sitemapUrl = `http://127.0.0.1:${storefrontPort}/sitemap.xml`
  const sitemap = await fetch(sitemapUrl)
  const sitemapXml = await sitemap.text()
  const laptopUrl = `${storefrontUrl}/${region}/products/${laptop.handle}`
  record("storefront-sitemap", {
    url: sitemapUrl,
    status: sitemap.status,
    listsSeededProduct: sitemapXml.includes(`<loc>${laptopUrl}</loc>`),
  })
  if (sitemap.status !== 200) {
    throw new Error(`${sitemapUrl} returned HTTP ${sitemap.status}, not 200.`)
  }
  if (!sitemapXml.includes(`<loc>${laptopUrl}</loc>`)) {
    throw new Error(`${sitemapUrl} does not list ${laptopUrl}.`)
  }

  // 7. The seeded catalog and the laptop filter work in a browser.
  await catalogBrowserCheck(storefrontUrl)
  record("catalog-browser-check", { url: storefrontUrl, result: "passed" })

  // 8. Both images run as the unprivileged node user, and the API and the
  // worker stop cleanly on SIGTERM within the grace period.
  for (const image of [names.backendImage, names.storefrontImage]) {
    const user = (
      await step("image-user", ["image", "inspect", "--format", "{{.Config.User}}", image])
    ).trim()
    record("image-user", { image, user })
    if (user !== "node") throw new Error(`${image} runs as "${user}", not node.`)
  }
  // Next.js keeps its data cache under .next/cache. The node user must be
  // able to write there, or the revalidated pages and fetches are not cached.
  created.containers.push(names.cacheCheck)
  const cacheCheck = await docker([
    "run",
    "--rm",
    "--name",
    names.cacheCheck,
    "--network",
    "none",
    "--entrypoint",
    "sh",
    names.storefrontImage,
    "-c",
    'id -un && mkdir -p .next/cache/fetch-cache && touch .next/cache/fetch-cache/check && stat -c "%U" .next .next/cache',
  ])
  const [cacheUser, ...cacheOwners] = cacheCheck.output.trim().split("\n")
  record("storefront-cache-write", { status: cacheCheck.status, user: cacheUser, owners: cacheOwners })
  if (cacheCheck.status !== 0 || cacheUser !== "node") {
    throw new Error(`The node user cannot write .next/cache in the storefront image: ${cacheCheck.output.trim()}`)
  }
  for (const name of [names.worker, names.api]) {
    const started = Date.now()
    await step("graceful-stop", ["stop", "--time", "10", name])
    const seconds = (Date.now() - started) / 1000
    const exitCode = Number(
      (await step("graceful-stop", ["inspect", "--format", "{{.State.ExitCode}}", name])).trim()
    )
    record("graceful-stop", { container: name, seconds, exitCode })
    if (exitCode !== 0 || seconds >= 10) {
      throw new Error(
        `${name} did not stop cleanly within 10 seconds: exit ${exitCode} after ${seconds} s.`
      )
    }
  }
} catch (error) {
  summary.errors.push(error instanceof Error ? error.message : String(error))
} finally {
  await cleanUp()
}

console.log("Linux container build networking check")
console.log(`- Docker engine: ${summary.engine ?? "unknown"}`)
for (const { name, ...details } of summary.steps) {
  console.log(`- ${name}: ${JSON.stringify(details)}`)
}
await writeFile(join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`)
console.log(`Logs and summary: ${outputDir}`)

if (summary.errors.length) {
  for (const error of summary.errors) console.error(`FAIL: ${error}`)
  process.exit(1)
}
console.log(
  "PASS: the release backend image migrated the database and ran the API and the " +
    "worker. The Admin kept a Secure session cookie through the local proxy. The " +
    "release storefront image built with --network host against the loopback proxy " +
    "URL, served a seeded product page and sitemap, and passed the catalog " +
    "browser check. Both images run as node, node can write the storefront cache, " +
    "and the API and the worker stopped cleanly."
)
