// Multi-process check (CMPE 48A task R2).
//
// The check starts two API processes and one worker process of the built
// backend on separate local ports. They share one PostgreSQL database and one
// password-protected Redis. It then runs the matrix of brief 02, stops and
// restarts one process at a time, and prints a final-state summary:
//
//   1. Roles. The APIs serve routes and the Admin. The worker serves only
//      /health and no Admin.
//   2. Sessions. One API issues a session. Both APIs accept its cookie, with no
//      bearer token. A replaced API still accepts it. The storefront's bearer
//      token path works on both APIs. An API with other signing secrets
//      rejects both, which shows that the secrets must match.
//   3. Events. A customer created through an API runs the tagged subscriber on
//      the worker and on no API. Events queued while the worker is stopped or
//      killed run after it restarts.
//   4. Durable workflow. A workflow started in one process waits for an async
//      step. Every process is replaced. A new process completes the step.
//   5. Locks. Two processes contend for one key at the same time and exactly
//      one gets it. A third contender is refused until the owner releases.
//   6. Publication (task E3). Every process has the same Pub/Sub emulator
//      settings. An approval requested through an API reaches the
//      notifications topic once, published by the worker and by no API. An
//      approval requested while the worker is stopped or killed stays pending
//      and the restarted worker publishes it when it starts. A quote that the
//      merchant previews through one API and sends through the other (task
//      Q1) reaches the quote-documents topic once, published by the worker
//      from the quote module's own outbox table.
//
// Every process log line is tagged with its process name. The check writes the
// tagged logs, per-process logs and a summary to the output directory.
//
// Requirements:
//   - MULTIPROCESS_CHECK_DATABASE_URL: a PostgreSQL connection that can create
//     databases. The check creates one database (multiprocess_check_<random>)
//     and drops it at the end. It changes no other database.
//   - MULTIPROCESS_CHECK_REDIS_URL: a disposable, password-protected Redis.
//     The path selects the database number. The check refuses to start when
//     that database holds any key, and it never deletes a key.
//   - MULTIPROCESS_CHECK_PUBSUB_EMULATOR_HOST: `host:port` of a local Pub/Sub
//     emulator on a loopback address. The check creates topics and
//     subscriptions in its own project ID there. It never calls Google Cloud.
//   - Dependencies installed with `pnpm install --frozen-lockfile`.
//
// Optional:
//   - MULTIPROCESS_CHECK_OUTPUT_DIR: directory for logs and the summary.
//
// The check generates every secret at run time, passes it to the child
// processes through the environment only, and removes it from every log. When
// it ends, also on failure or on SIGINT, SIGTERM or SIGHUP, it stops every
// process it started and drops its database.

import { spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { isDeepStrictEqual } from "node:util"
import {
  countKeyFamilies,
  describeEmulatorHost,
  describeRedisUrl,
  LineSplitter,
  parseMarker,
  redact,
  renderResults,
  sessionCookie,
  subscriberRuns,
} from "./lib/multiprocess-check.mjs"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const backendDir = join(checkout, "apps/backend")
const serverDir = join(backendDir, ".medusa/server")
const medusaBin = join(backendDir, "node_modules/.bin/medusa")
const requireFromBackend = createRequire(join(backendDir, "package.json"))

const serverUrl = process.env.MULTIPROCESS_CHECK_DATABASE_URL
if (!serverUrl) {
  console.error(
    "Set MULTIPROCESS_CHECK_DATABASE_URL to a PostgreSQL connection that can create databases."
  )
  process.exit(2)
}
let redisTarget
let pubsubEmulatorHost
try {
  redisTarget = describeRedisUrl(process.env.MULTIPROCESS_CHECK_REDIS_URL)
  pubsubEmulatorHost = describeEmulatorHost(process.env.MULTIPROCESS_CHECK_PUBSUB_EMULATOR_HOST)
} catch (error) {
  console.error(error.message)
  process.exit(2)
}

const runId = randomBytes(6).toString("hex")
const outputDir = process.env.MULTIPROCESS_CHECK_OUTPUT_DIR
  ? resolve(process.env.MULTIPROCESS_CHECK_OUTPUT_DIR)
  : await mkdtemp(join(tmpdir(), "multiprocess-check-"))
await mkdir(join(outputDir, "logs"), { recursive: true })

// Secrets are generated here and never written down. They go to the child
// processes through the environment and are removed from every log.
const demoPasswords = {
  DEMO_MERCHANT_PASSWORD: randomBytes(18).toString("base64url"),
  DEMO_BUYER_A_PASSWORD: randomBytes(18).toString("base64url"),
  DEMO_APPROVER_A_PASSWORD: randomBytes(18).toString("base64url"),
  DEMO_BUYER_B_PASSWORD: randomBytes(18).toString("base64url"),
}
const sharedSecrets = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  COOKIE_SECRET: randomBytes(32).toString("hex"),
}
const otherSecrets = {
  JWT_SECRET: randomBytes(32).toString("hex"),
  COOKIE_SECRET: randomBytes(32).toString("hex"),
}
const customerPassword = randomBytes(18).toString("base64url")
const databasePassword = new URL(serverUrl).password
const secrets = [
  ...Object.values(demoPasswords),
  ...Object.values(sharedSecrets),
  ...Object.values(otherSecrets),
  customerPassword,
  databasePassword && decodeURIComponent(databasePassword),
  databasePassword,
  redisTarget.password,
  redisTarget.rawPassword,
]
const hide = (text) => redact(text, secrets)

// Remove variables that could point the processes at another service.
const inherited = { ...process.env }
for (const name of Object.keys(inherited)) {
  if (
    name.startsWith("MULTIPROCESS_CHECK_") ||
    name.startsWith("DEMO_") ||
    name.startsWith("PUBSUB_") ||
    name.startsWith("GOOGLE_") ||
    name.startsWith("GCLOUD_") ||
    name.startsWith("CLOUDSDK_") ||
    [
      "DATABASE_URL",
      "DB_NAME",
      "REDIS_URL",
      "JWT_SECRET",
      "COOKIE_SECRET",
      "MEDUSA_WORKER_MODE",
      "MEDUSA_BACKEND_URL",
      "PUBLICATION_PUBLISHER",
    ].includes(name)
  ) {
    delete inherited[name]
  }
}

// Every process gets the same Pub/Sub settings. Only the worker publishes.
const pubsub = {
  projectId: `mp-check-${runId}`,
  topics: {
    notifications: `notifications-${runId}`,
    "quote-documents": `quote-documents-${runId}`,
  },
}
const pubsubEnv = {
  PUBSUB_EMULATOR_HOST: pubsubEmulatorHost,
  PUBSUB_PROJECT_ID: pubsub.projectId,
  PUBSUB_TOPIC_NOTIFICATIONS: pubsub.topics.notifications,
  PUBSUB_TOPIC_QUOTE_DOCUMENTS: pubsub.topics["quote-documents"],
}

const databaseName = `multiprocess_check_${runId}`
const databaseUrl = (() => {
  const url = new URL(serverUrl)
  url.pathname = `/${databaseName}`
  return url.href
})()

// ---------------------------------------------------------------------------
// Logs

const combinedLog = createWriteStream(join(outputDir, "combined.log"))
const logLines = [] // { tag, generation, text } in arrival order
const started = Date.now()
const stamp = () => `+${((Date.now() - started) / 1000).toFixed(1)}s`

function record(tag, generation, rawLine) {
  const text = hide(rawLine)
  logLines.push({ tag, generation, text })
  combinedLog.write(`[${tag}] ${text}\n`)
}

const note = (message) => {
  const line = `${stamp()} ${message}`
  console.log(line)
  record("check", 0, line)
}

// ---------------------------------------------------------------------------
// Processes

const children = new Set()
let interrupted = null

const baseEnv = (extra) => ({
  ...inherited,
  NODE_ENV: "production",
  DATABASE_URL: databaseUrl,
  REDIS_URL: redisTarget.url,
  ...sharedSecrets,
  STORE_CORS: "http://localhost:8000",
  ADMIN_CORS: "http://localhost:9000",
  AUTH_CORS: "http://localhost:9000",
  MULTIPROCESS_CHECK_ENABLED: "1",
  ...pubsubEnv,
  ...extra,
})

function ensureNotInterrupted() {
  if (interrupted) throw new Error(`The check was interrupted by ${interrupted}.`)
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

async function waitUntil(check, what, { timeout = 60_000, interval = 250 } = {}) {
  const deadline = Date.now() + timeout
  for (;;) {
    ensureNotInterrupted()
    const value = await check()
    if (value) return value
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeout / 1000}s waiting for ${what}.`)
    await sleep(interval)
  }
}

async function freePort() {
  return new Promise((done, fail) => {
    const server = createServer()
    server.once("error", fail)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address()
      server.close(() => done(port))
    })
  })
}

// Starts a child with its output tagged, redacted and recorded.
function spawnTagged(tag, generation, command, args, { cwd, env, stdin = "ignore" }) {
  ensureNotInterrupted()
  const logFile = createWriteStream(join(outputDir, "logs", `${tag}.log`), { flags: "a" })
  logFile.write(`--- generation ${generation} starts ---\n`)
  const child = spawn(command, args, {
    cwd,
    env,
    detached: true,
    stdio: [stdin, "pipe", "pipe"],
  })
  children.add(child)
  const lines = []
  const sink = () =>
    new LineSplitter((line) => {
      lines.push(line)
      record(tag, generation, line)
      logFile.write(`${hide(line)}\n`)
    })
  const out = sink()
  const err = sink()
  child.stdout.on("data", (chunk) => out.push(chunk))
  child.stderr.on("data", (chunk) => err.push(chunk))
  const exited = new Promise((done) => {
    child.once("close", (code, signal) => {
      out.flush()
      err.flush()
      children.delete(child)
      logFile.end(`--- generation ${generation} exited code=${code} signal=${signal} ---\n`)
      done({ code, signal })
    })
  })
  child.once("error", (error) => record(tag, generation, `spawn error: ${error.message}`))
  return { child, exited, lines }
}

function killGroup(child, signal) {
  try {
    process.kill(-child.pid, signal)
  } catch {
    // The group is already gone.
  }
}

class BackendProcess {
  constructor({ tag, mode, extraEnv = {} }) {
    this.tag = tag
    this.mode = mode
    this.extraEnv = extraEnv
    this.port = null
    this.generation = 0
    this.history = []
    this.current = null
  }

  get url() {
    return `http://127.0.0.1:${this.port}`
  }

  get pid() {
    return this.current?.child.pid
  }

  async start() {
    this.port ??= await freePort()
    this.generation += 1
    const generation = this.generation
    const run = spawnTagged(
      this.tag,
      generation,
      medusaBin,
      ["start", "-H", "127.0.0.1", "-p", String(this.port)],
      {
        cwd: serverDir,
        env: baseEnv({
          MEDUSA_WORKER_MODE: this.mode,
          MULTIPROCESS_CHECK_PROCESS: this.tag,
          ...this.extraEnv,
        }),
      }
    )
    this.current = run
    const entry = { generation, pid: run.child.pid, startedAt: stamp(), stoppedAt: null, stop: null }
    this.history.push(entry)
    run.exited.then(({ code, signal }) => {
      entry.stoppedAt ??= stamp()
      entry.exit = signal ? `signal ${signal}` : `code ${code}`
    })
    await waitUntil(
      async () => {
        if (entry.exit) {
          throw new Error(`${this.tag} exited during startup (${entry.exit}). See logs/${this.tag}.log.`)
        }
        try {
          return (await fetch(`${this.url}/health`)).status === 200
        } catch {
          return false
        }
      },
      `${this.tag} to answer /health`,
      { timeout: 120_000 }
    )
    note(`${this.tag} is up (${this.mode}, pid ${run.child.pid}, port ${this.port}).`)
  }

  async stop(signal = "SIGTERM") {
    const run = this.current
    if (!run) return
    const entry = this.history.at(-1)
    entry.stop = signal
    note(`${this.tag} stops with ${signal} (pid ${run.child.pid}).`)
    killGroup(run.child, signal)
    const result = await Promise.race([run.exited, sleep(40_000).then(() => null)])
    if (!result) {
      note(`${this.tag} ignored ${signal}. Sending SIGKILL.`)
      killGroup(run.child, "SIGKILL")
      await run.exited
    }
    this.current = null
  }

  /** True when the process answers /health. */
  async healthy() {
    try {
      return (await fetch(`${this.url}/health`)).status === 200
    } catch {
      return false
    }
  }
}

// Runs one medusa command to its end and returns its output.
async function runCommand(tag, args, { env, cwd = serverDir }) {
  const run = spawnTagged(tag, 1, medusaBin, args, { cwd, env })
  const { code } = await run.exited
  return { code, output: run.lines.join("\n") }
}

// Starts a `medusa exec` action. The handle lets a caller wait for a marker,
// write to stdin and wait for the exit.
function startAction(tag, action, args = []) {
  const run = spawnTagged(
    tag,
    1,
    medusaBin,
    ["exec", "./src/scripts/multiprocess-check.js", action, ...args],
    {
      cwd: serverDir,
      env: baseEnv({ MEDUSA_WORKER_MODE: "server", MULTIPROCESS_CHECK_PROCESS: tag }),
      stdin: "pipe",
    }
  )
  return {
    ...run,
    markers: () => run.lines.map(parseMarker).filter(Boolean),
    release: () => run.child.stdin.write("release\n"),
    async marker(kind, timeout = 120_000) {
      return waitUntil(
        () => this.markers().find((marker) => marker.kind === kind),
        `${tag} to print ${kind}`,
        { timeout }
      )
    },
  }
}

async function runAction(tag, action, args = []) {
  const handle = startAction(tag, action, args)
  const { code } = await handle.exited
  return { code, markers: handle.markers(), lines: handle.lines }
}

// ---------------------------------------------------------------------------
// Services

const { Client } = requireFromBackend("pg")
const Redis = requireFromBackend("ioredis")

async function withDatabase(url, action) {
  const client = new Client({ connectionString: url })
  await client.connect()
  try {
    return await action(client)
  } finally {
    await client.end()
  }
}

// The observer subscribes to both topics in the emulator and acknowledges every
// message, so each publish is one delivery.
const { PubSub } = requireFromBackend("@google-cloud/pubsub")
const deliveries = [] // { topic, messageId, eventId, attributes, data }
const observerSubscriptions = []
let pubsubClient = null

async function observeTopics() {
  // The client reads the emulator address from the environment. Children get
  // their own copy of it through baseEnv.
  process.env.PUBSUB_EMULATOR_HOST = pubsubEmulatorHost
  // The default universe domain keeps the auth library from probing the
  // Compute Engine metadata server. The client stays in emulator mode.
  pubsubClient = new PubSub({ projectId: pubsub.projectId, clientOptions: { universeDomain: "googleapis.com" } })
  for (const [logical, name] of Object.entries(pubsub.topics)) {
    const [topic] = await pubsubClient.createTopic(name)
    const [subscription] = await topic.createSubscription(`${name}-observer`)
    subscription.on("message", (message) => {
      deliveries.push({
        topic: logical,
        messageId: message.id,
        eventId: message.attributes.event_id,
        attributes: { ...message.attributes },
        data: message.data.toString("utf8"),
      })
      message.ack()
    })
    subscription.on("error", (error) => note(`Observer error on ${name}: ${error.message}`))
    observerSubscriptions.push(subscription)
  }
}

const deliveriesOf = (eventId) => deliveries.filter((delivery) => delivery.eventId === eventId)

// Approval and order intents are rows of publication_intent. Quote document
// requests are rows of quote_revision in the quote module (task Q1).
const OUTBOX_TABLES = ["publication_intent", "quote_revision"]

async function intentRow(eventId, table = "publication_intent") {
  if (!OUTBOX_TABLES.includes(table)) throw new Error(`${table} is not an outbox table.`)
  const { rows } = await withDatabase(databaseUrl, (client) =>
    client.query(
      `SELECT event_id, topic, status, envelope, attempts, message_id, claimed_by
       FROM ${table} WHERE event_id = $1`,
      [eventId]
    )
  )
  return rows[0] ?? null
}

// The publisher logs one line per acknowledged and marked publish.
const publishLines = (eventId) =>
  logLines.filter((line) => line.text.includes(`Publication published event_id=${eventId} `))

let databaseCreated = false
const redis = new Redis(redisTarget.url, { maxRetriesPerRequest: 2 })
redis.on("error", () => {})

const allKeys = async () => {
  const keys = []
  let cursor = "0"
  do {
    const [next, batch] = await redis.scan(cursor, "COUNT", 500)
    cursor = next
    keys.push(...batch)
  } while (cursor !== "0")
  return keys.sort()
}

// BullMQ keeps the jobs that wait for a worker in the `wait` list, or in the
// `prioritized` set when the job has a priority. The event bus module uses a
// prefix with the service name.
const EVENT_QUEUE = "RedisEventBusService:events-queue"
const waitingEvents = async () =>
  (await redis.llen(`${EVENT_QUEUE}:wait`)) + (await redis.zcard(`${EVENT_QUEUE}:prioritized`))

// ---------------------------------------------------------------------------
// HTTP

// A TLS-terminating ingress sets this header. In production mode Medusa marks
// the session cookie Secure and Express then sets it only for a request that
// arrives over HTTPS, so the check sends the header like the ingress does.
const FORWARDED = { "x-forwarded-proto": "https" }
let publishableKey = null

async function http(base, path, { method = "GET", headers = {}, body, store = false } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: {
      ...FORWARDED,
      ...(store ? { "x-publishable-api-key": publishableKey } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "manual",
  })
  const text = await response.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    // Not JSON.
  }
  return { status: response.status, json, text, headers: response.headers }
}

const expectStatus = (response, expected, what) => {
  if (response.status !== expected) {
    throw new Error(`${what}: expected HTTP ${expected}, got ${response.status} ${response.text.slice(0, 160)}`)
  }
  return response
}

let customerCount = 0

// Registers and creates a customer through the API, as a storefront does. The
// create call emits customer.created.
async function createCustomer(api) {
  const email = `mp-${runId}-${++customerCount}@example.test`
  const registered = expectStatus(
    await http(api.url, "/auth/customer/emailpass/register", {
      method: "POST",
      body: { email, password: customerPassword },
    }),
    200,
    "register"
  )
  secrets.push(registered.json.token)
  const created = expectStatus(
    await http(api.url, "/store/customers", {
      method: "POST",
      store: true,
      headers: { authorization: `Bearer ${registered.json.token}` },
      body: { email, first_name: "Multi", last_name: "Process" },
    }),
    200,
    "create customer"
  )
  return { id: created.json.customer.id, email }
}

const me = (api, headers) => http(api.url, "/store/customers/me", { store: true, headers })

// The demo buyer requests an approval for a new cart, as the storefront does.
// The approval workflow runs in the API process and commits the pending
// publication intent there.
let storefront = null
async function createDemoCart(api, token) {
  const auth = { authorization: `Bearer ${token}` }
  if (!storefront) {
    const { regions } = expectStatus(await http(api.url, "/store/regions", { store: true }), 200, "regions").json
    const region = regions.find(
      (candidate) => candidate.currency_code === "eur" && candidate.countries?.some((c) => c.iso_2 === "dk")
    )
    if (!region) throw new Error("No EUR region contains Denmark.")
    const { products } = expectStatus(
      await http(api.url, `/store/products?region_id=${region.id}&fields=id,*variants`, { store: true }),
      200,
      "products"
    ).json
    const variant = products.flatMap((product) => product.variants ?? []).find((v) => v.sku === "WEBCAM-BLACK")
    if (!variant) throw new Error("The demo variant WEBCAM-BLACK is not for sale.")
    const { customer } = expectStatus(
      await http(api.url, "/store/customers/me?fields=*employee", { store: true, headers: auth }),
      200,
      "buyer profile"
    ).json
    if (!customer.employee?.company_id) throw new Error("The demo buyer has no company.")
    storefront = { regionId: region.id, variantId: variant.id, companyId: customer.employee.company_id, email: customer.email }
  }
  const { cart } = expectStatus(
    await http(api.url, "/store/carts", {
      method: "POST",
      store: true,
      headers: auth,
      body: {
        region_id: storefront.regionId,
        email: storefront.email,
        metadata: { company_id: storefront.companyId },
        shipping_address: {
          first_name: "Buyer",
          last_name: "Example",
          address_1: "Demo Street 1",
          city: "Copenhagen",
          postal_code: "1050",
          country_code: "dk",
        },
        items: [{ variant_id: storefront.variantId, quantity: 1 }],
      },
    }),
    200,
    "create cart"
  ).json
  return cart
}

async function requestApproval(api, token) {
  const auth = { authorization: `Bearer ${token}` }
  const cart = await createDemoCart(api, token)
  const { approvals } = expectStatus(
    await http(api.url, `/store/carts/${cart.id}/approvals`, { method: "POST", store: true, headers: auth, body: {} }),
    200,
    "request approval"
  ).json
  const approval = approvals.find((candidate) => candidate.type === "admin")
  if (!approval) throw new Error(`The request created no Admin approval: ${JSON.stringify(approvals)}.`)
  // The request stages one envelope per company admin (N1). Company A has one
  // admin, so the business event has one row, and its event ID names the admin.
  // A running worker can publish the row before this read, so the status is
  // not checked here. The worker-stopped check asserts that the row is pending.
  const businessEventId = `approval-${approval.id}-requested`
  const { rows } = await withDatabase(databaseUrl, (client) =>
    client.query(`SELECT event_id FROM publication_intent WHERE business_event_id = $1`, [businessEventId])
  )
  if (rows.length !== 1) {
    throw new Error(`${businessEventId} has ${rows.length} rows, expected one row.`)
  }
  return { approvalId: approval.id, cartId: cart.id, eventId: rows[0].event_id }
}

// The demo buyer requests a quote through API A. The merchant reads the
// preview and its edit version through API A and sends that version through
// API B. The send commits the revision and its intent in the API process.
async function sendDemoQuote(buyerToken) {
  const buyerAuth = { authorization: `Bearer ${buyerToken}` }
  const cart = await createDemoCart(api.a, buyerToken)
  const { quote } = expectStatus(
    await http(api.a.url, "/store/quotes", { method: "POST", store: true, headers: buyerAuth, body: { cart_id: cart.id } }),
    200,
    "request quote"
  ).json
  const login = expectStatus(
    await http(api.b.url, "/auth/user/emailpass", {
      method: "POST",
      body: { email: "merchant@example.test", password: demoPasswords.DEMO_MERCHANT_PASSWORD },
    }),
    200,
    "merchant sign in"
  )
  secrets.push(login.json.token)
  const merchantAuth = { authorization: `Bearer ${login.json.token}` }
  const preview = expectStatus(
    await http(api.a.url, `/admin/quotes/${quote.id}/preview`, { headers: merchantAuth }),
    200,
    "merchant preview"
  ).json
  const sent = expectStatus(
    await http(api.b.url, `/admin/quotes/${quote.id}/send`, {
      method: "POST",
      headers: merchantAuth,
      body: { edit_version: preview.edit_version },
    }),
    200,
    "merchant send"
  ).json
  const eventId = `quote-${quote.id}-sent-r1`
  if (sent.revision?.event_id !== eventId || sent.quote?.status !== "pending_customer") {
    throw new Error(`The send returned ${JSON.stringify({ revision: sent.revision?.event_id, status: sent.quote?.status })}.`)
  }
  return { quoteId: quote.id, eventId, editVersion: preview.edit_version }
}

// Waits for the delivery of one event and checks it against the stored intent.
async function expectPublishedOnce(eventId, what, { table = "publication_intent", topic = "notifications" } = {}) {
  await waitUntil(() => deliveriesOf(eventId).length > 0, `the delivery of ${eventId} ${what}`, { timeout: 60_000 })
  await sleep(2000)
  const received = deliveriesOf(eventId)
  if (received.length !== 1) throw new Error(`${eventId} has ${received.length} deliveries, expected 1.`)
  const [delivery] = received
  const row = await waitUntil(
    async () => {
      const current = await intentRow(eventId, table)
      return current?.status === "published" ? current : null
    },
    `the intent ${eventId} to be marked published`,
    { timeout: 30_000 }
  )
  if (delivery.topic !== topic || row.topic !== topic) {
    throw new Error(`${eventId} went to ${delivery.topic}, stored for ${row.topic}.`)
  }
  if (!isDeepStrictEqual(JSON.parse(delivery.data), row.envelope)) {
    throw new Error(`The delivered data differs from the stored envelope of ${eventId}.`)
  }
  if (delivery.attributes.event_id !== row.envelope.event_id || delivery.attributes.kind !== row.envelope.kind) {
    throw new Error(`The attributes of ${eventId} differ from the envelope: ${JSON.stringify(delivery.attributes)}.`)
  }
  if (row.message_id !== delivery.messageId) {
    throw new Error(`The row stores message ${row.message_id}, the topic delivered ${delivery.messageId}.`)
  }
  const publishers = [...new Set(publishLines(eventId).map((line) => line.tag))]
  if (publishers.join() !== "worker") throw new Error(`${eventId} was published by ${publishers.join(", ") || "no process"}.`)
  return { delivery, row, publishers }
}

// ---------------------------------------------------------------------------
// Results

const results = []
const summary = { runId, startedAt: new Date().toISOString(), phases: {} }
let phaseName = "setup"

async function check(name, action) {
  const t0 = Date.now()
  try {
    const detail = await action()
    results.push({ phase: phaseName, name, ok: true, detail, ms: Date.now() - t0 })
    note(`PASS ${phaseName}: ${name}${detail ? ` - ${detail}` : ""}`)
    return true
  } catch (error) {
    results.push({ phase: phaseName, name, ok: false, detail: error.message, ms: Date.now() - t0 })
    note(`FAIL ${phaseName}: ${name} - ${error.message}`)
    return false
  }
}

async function prerequisite(name, action) {
  if (!(await check(name, action))) throw new Error(`A setup step failed: ${name}`)
}

const phase = (name) => {
  phaseName = name
  note(`== ${name}`)
}

const markersFor = (predicate) =>
  logLines
    .map((line) => ({ line, marker: parseMarker(line.text) }))
    .filter(({ marker }) => marker && predicate(marker, logLines))

const subscriberLines = (id) =>
  markersFor((marker) => marker.kind === "subscriber" && marker.fields.id === id).map(
    ({ line, marker }) => ({ tag: line.tag, fields: marker.fields })
  )

const waitForSubscriber = (id, what) =>
  waitUntil(() => subscriberLines(id).length > 0, `the subscriber for ${id} ${what}`, {
    timeout: 90_000,
  })

// ---------------------------------------------------------------------------
// Cleanup

let cleaning = null
async function cleanup() {
  cleaning ??= (async () => {
    for (const child of children) killGroup(child, "SIGTERM")
    await sleep(500)
    for (const child of children) killGroup(child, "SIGKILL")
    await redis.quit().catch(() => {})
    await Promise.allSettled(observerSubscriptions.map((subscription) => subscription.close()))
    await pubsubClient?.close().catch(() => {})
    if (databaseCreated) {
      await withDatabase(serverUrl, (client) =>
        client.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`)
      ).catch((error) => console.error(`Could not drop ${databaseName}: ${error.message}`))
    }
    await new Promise((done) => combinedLog.end(done))
  })()
  return cleaning
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    interrupted = signal
    cleanup().finally(() => process.exit(130))
  })
}

// ---------------------------------------------------------------------------
// The check

const api = {
  a: new BackendProcess({ tag: "api-a", mode: "server" }),
  b: new BackendProcess({ tag: "api-b", mode: "server" }),
}
const worker = new BackendProcess({ tag: "worker", mode: "worker" })
const processes = [api.a, api.b, worker]

async function main() {
  // Setup ------------------------------------------------------------------
  phase("setup")
  await prerequisite("Redis is reachable with its password and the selected database is empty", async () => {
    await redis.ping()
    const size = await redis.dbsize()
    if (size !== 0) {
      throw new Error(
        `Redis database ${redisTarget.database} holds ${size} keys. Use an empty, disposable database.`
      )
    }
    return `database ${redisTarget.database}`
  })

  await prerequisite("Build the backend", async () => {
    const build = await runCommand("build", ["build"], {
      cwd: backendDir,
      env: { ...inherited, NODE_ENV: "production" },
    })
    if (build.code !== 0) throw new Error(`medusa build exited with ${build.code}. See logs/build.log.`)
  })

  await withDatabase(serverUrl, (client) => client.query(`CREATE DATABASE "${databaseName}"`))
  databaseCreated = true

  // The release job and the fixtures run before any process starts. They run
  // without REDIS_URL, so events from the fixtures stay in memory and the
  // worker finds no stale event in Redis.
  const setupEnv = baseEnv({ ...demoPasswords })
  delete setupEnv.REDIS_URL
  delete setupEnv.MULTIPROCESS_CHECK_ENABLED
  await prerequisite("Migrate the empty database once with the release command", async () => {
    const migrate = await runCommand("migrate", ["db:migrate"], { env: setupEnv })
    if (migrate.code !== 0) throw new Error(`medusa db:migrate exited with ${migrate.code}. See logs/migrate.log.`)
  })
  await prerequisite("Create the demo fixtures", async () => {
    const fixtures = await runCommand("fixtures", ["exec", "./src/scripts/demo-fixtures.js"], {
      env: setupEnv,
    })
    if (fixtures.code !== 0) throw new Error(`demo-fixtures exited with ${fixtures.code}. See logs/fixtures.log.`)
  })
  await prerequisite("Read the publishable key and the demo buyer", async () => {
    const { rows } = await withDatabase(databaseUrl, (client) =>
      client.query(`SELECT token FROM api_key WHERE type = 'publishable' AND deleted_at IS NULL LIMIT 1`)
    )
    publishableKey = rows[0]?.token
    if (!publishableKey) throw new Error("The seed created no publishable API key.")
    secrets.push(publishableKey)
    return "publishable key found"
  })

  await prerequisite("The effective providers are the Redis providers", async () => {
    const { code, markers } = await runAction("exec-providers", "providers")
    if (code !== 0) throw new Error(`providers action exited with ${code}.`)
    const report = JSON.parse(markers.find((m) => m.kind === "providers").fields.report)
    const got = {
      sessionStore: report.sessionStore,
      eventBus: report.eventBus.service,
      engine: report.workflowEngine.storage,
      lockProvider: report.locking.defaultProvider,
    }
    const want = {
      sessionStore: "redis",
      eventBus: "RedisEventBusService",
      engine: "RedisDistributedTransactionStorage",
      lockProvider: "locking-redis",
    }
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      throw new Error(`Providers differ. Got ${JSON.stringify(got)}.`)
    }
    return JSON.stringify(got)
  })

  await prerequisite("Create the Pub/Sub topics and observer subscriptions in the emulator", async () => {
    await observeTopics()
    return `project ${pubsub.projectId}, topics ${Object.values(pubsub.topics).join(", ")}`
  })

  await prerequisite("Start API A, API B and the worker on separate ports", async () => {
    await api.a.start()
    await api.b.start()
    await worker.start()
    return processes.map((p) => `${p.tag}:${p.port}`).join(" ")
  })

  // Roles ------------------------------------------------------------------
  phase("roles")
  await check("Both APIs serve routes and the Admin", async () => {
    for (const p of [api.a, api.b]) {
      expectStatus(await http(p.url, "/store/regions", { store: true }), 200, `${p.tag} /store/regions`)
      expectStatus(await http(p.url, "/app"), 200, `${p.tag} /app`)
    }
  })
  await check("The worker serves only /health and no Admin", async () => {
    expectStatus(await http(worker.url, "/health"), 200, "worker /health")
    expectStatus(await http(worker.url, "/app"), 404, "worker /app")
    expectStatus(await http(worker.url, "/store/regions", { store: true }), 404, "worker /store/regions")
  })

  // Sessions and bearer tokens ------------------------------------------------
  phase("sessions")
  const buyer = { email: "buyer-a@example.test" }
  const buyerLogin = async () => {
    const response = await http(api.a.url, "/auth/customer/emailpass", {
      method: "POST",
      body: { email: buyer.email, password: demoPasswords.DEMO_BUYER_A_PASSWORD },
    })
    expectStatus(response, 200, "demo buyer sign in")
    secrets.push(response.json.token)
    return response.json.token
  }
  let session
  let buyerId
  await check("A session issued by API A is accepted by API A and API B without a bearer token", async () => {
    const token = await buyerLogin()
    const opened = expectStatus(
      await http(api.a.url, "/auth/session", { method: "POST", headers: { authorization: `Bearer ${token}` } }),
      200,
      "open session"
    )
    const cookie = sessionCookie(opened.headers.getSetCookie())
    if (!cookie) throw new Error("API A set no session cookie.")
    secrets.push(cookie.split("=")[1], decodeURIComponent(cookie.split("=")[1]))
    session = { token, cookie }
    const ids = []
    for (const p of [api.a, api.b]) {
      const response = expectStatus(await me(p, { cookie: session.cookie }), 200, `${p.tag} with the cookie`)
      ids.push(response.json.customer.id)
    }
    if (ids[0] !== ids[1]) throw new Error(`The APIs saw different customers: ${ids.join(", ")}.`)
    buyerId = ids[0]
    return `customer ${buyerId} on both APIs`
  })
  await check("The session is stored in Redis with a ten-hour lifetime", async () => {
    const keys = (await allKeys()).filter((key) => key.startsWith("sess:"))
    if (keys.length === 0) throw new Error("Redis holds no sess: key.")
    const stored = JSON.parse(await redis.get(keys[0]))
    if (stored.auth_context?.actor_type !== "customer") throw new Error("The stored session is not a customer session.")
    const ttl = await redis.ttl(keys[0])
    if (!(ttl > 9.9 * 3600 && ttl <= 10 * 3600)) throw new Error(`Unexpected session TTL ${ttl}s.`)
    return `${keys.length} session key(s), TTL ${ttl}s`
  })
  await check("A request without the cookie or token is refused on both APIs", async () => {
    for (const p of [api.a, api.b]) expectStatus(await me(p), 401, `${p.tag} anonymous`)
  })
  await check("The storefront bearer token is accepted by both APIs", async () => {
    for (const p of [api.a, api.b]) {
      const response = expectStatus(
        await me(p, { authorization: `Bearer ${session.token}` }),
        200,
        `${p.tag} with the bearer token`
      )
      if (response.json.customer.id !== buyerId) throw new Error(`${p.tag} saw another customer.`)
    }
  })
  await check("The session cookie is not set for a request that did not arrive over HTTPS", async () => {
    const response = await http(api.a.url, "/auth/session", {
      method: "POST",
      headers: { authorization: `Bearer ${session.token}`, "x-forwarded-proto": "http" },
    })
    expectStatus(response, 200, "open session over HTTP")
    if (sessionCookie(response.headers.getSetCookie())) {
      throw new Error("The API set a Secure cookie for a plain HTTP request.")
    }
    return "the ingress must forward X-Forwarded-Proto: https"
  })
  await check("An API with other signing secrets rejects the token and the cookie", async () => {
    const stranger = new BackendProcess({
      tag: "api-other-secrets",
      mode: "server",
      extraEnv: otherSecrets,
    })
    await stranger.start()
    try {
      expectStatus(await me(stranger, { authorization: `Bearer ${session.token}` }), 401, "bearer token")
      expectStatus(await me(stranger, { cookie: session.cookie }), 401, "session cookie")
    } finally {
      await stranger.stop()
    }
    summary.otherSecretsProcess = { tag: stranger.tag, port: stranger.port, generations: stranger.history }
  })

  // Durable workflow: start ----------------------------------------------------
  phase("durable workflow")
  const transactionId = `mp-${runId}`
  await check("Start the workflow in its own process and leave its async step waiting", async () => {
    const { code, markers } = await runAction("exec-workflow-start", "workflow-start", [transactionId])
    const started = markers.find((m) => m.kind === "workflow-started")
    if (code !== 0 || !started) throw new Error(`workflow-start exited with ${code}.`)
    if (started.fields.finished !== "false") throw new Error("The workflow finished without waiting.")
    const { rows } = await withDatabase(databaseUrl, (client) =>
      client.query(`SELECT state FROM workflow_execution WHERE transaction_id = $1`, [transactionId])
    )
    if (!rows.length || rows.some((row) => row.state === "done")) {
      throw new Error(`Unexpected execution rows: ${JSON.stringify(rows)}.`)
    }
    const keys = (await allKeys()).filter((key) => key.includes(transactionId))
    summary.workflowRedisKeysBefore = keys.length
    return `execution state ${rows.map((row) => row.state).join(",")} in PostgreSQL, ${keys.length} key(s) in Redis`
  })

  // Events ----------------------------------------------------------------------
  phase("events")
  await check("A customer created through API B runs the subscriber on the worker and on no API", async () => {
    const customer = await createCustomer(api.b)
    await waitForSubscriber(customer.id, "to run")
    const lines = subscriberLines(customer.id)
    const tags = [...new Set(lines.map((line) => line.tag))]
    if (tags.join() !== "worker") throw new Error(`The subscriber ran on ${tags.join(", ")}.`)
    if (lines[0].fields.worker_mode !== "worker") {
      throw new Error(`The subscriber saw worker_mode=${lines[0].fields.worker_mode}.`)
    }
    return `${customer.id} ran ${lines.length} time on worker pid ${lines[0].fields.pid}`
  })

  // Publication -----------------------------------------------------------------
  phase("publication")
  let buyerToken
  await check("Only the worker starts the publishers, with the same Pub/Sub settings on every process", async () => {
    // One publisher for each outbox table: publication_intent and quote_revision.
    const started = (tag, table) =>
      logLines.some(
        (line) =>
          line.tag === tag &&
          line.text.includes("Publication publisher started") &&
          (!table || line.text.includes(`store=${table}`))
      )
    const refused = (tag, table) =>
      logLines.some(
        (line) =>
          line.tag === tag &&
          line.text.includes("Publication publisher disabled: the server role does not publish") &&
          line.text.includes(`store=${table}`)
      )
    for (const table of OUTBOX_TABLES) {
      if (!started("worker", table)) throw new Error(`The worker logged no publisher start for ${table}.`)
    }
    for (const tag of ["api-a", "api-b"]) {
      if (started(tag)) throw new Error(`${tag} started a publisher.`)
      for (const table of OUTBOX_TABLES) {
        if (!refused(tag, table)) throw new Error(`${tag} did not log that the server role does not publish ${table}.`)
      }
    }
    return `worker started ${OUTBOX_TABLES.join(" and ")}, api-a and api-b disabled by role`
  })
  await check("An approval requested through API A reaches the notifications topic once, published by the worker", async () => {
    buyerToken = await buyerLogin()
    const { eventId } = await requestApproval(api.a, buyerToken)
    const { delivery, row } = await expectPublishedOnce(eventId, "after the request")
    summary.publication = { firstEventId: eventId }
    return `${eventId} message ${delivery.messageId}, attempts ${row.attempts}`
  })
  await check("A quote previewed through API A and sent through API B reaches the quote-documents topic once, published by the worker", async () => {
    const { eventId, editVersion } = await sendDemoQuote(buyerToken)
    const { delivery, row } = await expectPublishedOnce(eventId, "after the merchant send", {
      table: "quote_revision",
      topic: "quote-documents",
    })
    if (row.envelope.revision !== 1) throw new Error(`The first send stored revision ${row.envelope.revision}.`)
    summary.publication = { ...summary.publication, quoteEventId: eventId }
    return `${eventId} edit version ${editVersion}, message ${delivery.messageId}, attempts ${row.attempts}`
  })

  // Rolling restarts: one process at a time ---------------------------------------
  phase("restarts")
  const sessionStillWorks = async (p, what) => {
    const response = expectStatus(await me(p, { cookie: session.cookie }), 200, `${p.tag} ${what}`)
    if (response.json.customer.id !== buyerId) throw new Error(`${p.tag} saw another customer.`)
  }
  const survivor = async (stopped, signal) => {
    const other = stopped === api.a ? api.b : api.a
    const oldPid = stopped.pid
    await check(`Stop ${stopped.tag} with ${signal}: ${other.tag} keeps serving the session and the worker keeps running`, async () => {
      await stopped.stop(signal)
      if (await stopped.healthy()) throw new Error(`${stopped.tag} still answers.`)
      await sessionStillWorks(other, "after the stop")
      const customer = await createCustomer(other)
      await waitForSubscriber(customer.id, `while ${stopped.tag} is down`)
    })
    await check(`Restart ${stopped.tag} as a new process: the original session cookie still works on it`, async () => {
      await stopped.start()
      if (stopped.pid === oldPid) throw new Error("The process was not replaced.")
      await sessionStillWorks(stopped, "after the replacement")
      await sessionStillWorks(other, "after the replacement")
      return `pid ${oldPid} -> ${stopped.pid}`
    })
  }
  await survivor(api.a, "SIGKILL")
  await survivor(api.b, "SIGTERM")

  const workerStops = async (signal, expectedRuns) => {
    const label = signal === "SIGTERM" ? "gracefully" : "with a crash"
    const queued = []
    let pendingApproval
    await check(`Stop the worker ${label}: the APIs keep serving and events wait in the Redis queue`, async () => {
      await worker.stop(signal)
      if (await worker.healthy()) throw new Error("The worker still answers.")
      await sessionStillWorks(api.a, "while the worker is down")
      await sessionStillWorks(api.b, "while the worker is down")
      for (const p of [api.a, api.b, api.a]) queued.push(await createCustomer(p))
      await sleep(3000)
      const ran = queued.filter((customer) => subscriberLines(customer.id).length > 0)
      if (ran.length) throw new Error(`${ran.length} event(s) ran with no worker.`)
      const waiting = await waitingEvents()
      if (waiting < queued.length) {
        throw new Error(`The queue holds ${waiting} waiting job(s), expected at least ${queued.length}.`)
      }
      return `${queued.length} customers created, ${waiting} waiting job(s) in the Redis event queue`
    })
    await check(`An approval requested while the worker is stopped ${label} stays pending and unpublished`, async () => {
      pendingApproval = await requestApproval(api.b, buyerToken)
      await sleep(3000)
      const row = await intentRow(pendingApproval.eventId)
      if (row?.status !== "pending") throw new Error(`The intent is ${row?.status ?? "missing"}, expected pending.`)
      if (deliveriesOf(pendingApproval.eventId).length) throw new Error("The approval was published with no worker.")
      return `${pendingApproval.eventId} pending, ${row.attempts} attempt(s)`
    })
    await check(`Restart the worker: every queued event runs on it ${expectedRuns}`, async () => {
      await worker.start()
      for (const customer of queued) await waitForSubscriber(customer.id, "after the worker restart")
      await sleep(2000)
      const counts = queued.map((customer) => subscriberLines(customer.id).length)
      const tags = new Set(queued.flatMap((customer) => subscriberLines(customer.id).map((line) => line.tag)))
      if ([...tags].join() !== "worker") throw new Error(`The subscribers ran on ${[...tags].join(", ")}.`)
      if (expectedRuns === "exactly once" && counts.some((count) => count !== 1)) {
        throw new Error(`Run counts ${counts.join(",")}, expected 1 each.`)
      }
      const waiting = await waitingEvents()
      if (waiting !== 0) throw new Error(`${waiting} job(s) still wait in the queue.`)
      return `run counts ${counts.join(",")}, queue drained`
    })
    await check(`The restarted worker publishes the approval that waited ${label}`, async () => {
      if (!pendingApproval) throw new Error("No approval waited for the worker.")
      const generation = worker.generation
      const { delivery } = await expectPublishedOnce(pendingApproval.eventId, "after the worker restart")
      const line = publishLines(pendingApproval.eventId)[0]
      if (line.generation !== generation) {
        throw new Error(`Generation ${line.generation} published it, expected the restarted generation ${generation}.`)
      }
      return `${pendingApproval.eventId} message ${delivery.messageId} from worker generation ${generation}`
    })
  }
  await workerStops("SIGTERM", "exactly once")
  await workerStops("SIGKILL", "at least once")

  // Durable workflow: resume ---------------------------------------------------
  phase("durable workflow")
  await check("Complete the waiting step from a new process after every process was replaced", async () => {
    for (const p of processes) {
      if (p.history.length < 2) throw new Error(`${p.tag} was not replaced.`)
    }
    const { code, markers } = await runAction("exec-workflow-resume", "workflow-resume", [transactionId])
    const resumed = markers.find((m) => m.kind === "workflow-resumed")
    if (code !== 0 || !resumed) throw new Error(`workflow-resume exited with ${code}.`)
    if (resumed.fields.finished !== "true") throw new Error("The workflow did not finish after the resume.")
    const result = JSON.parse(resumed.fields.result)
    if (result.approval !== "approved" || result.finished_by !== "exec-workflow-resume") {
      throw new Error(`Unexpected workflow result ${JSON.stringify(result)}.`)
    }
    const { rows } = await withDatabase(databaseUrl, (client) =>
      client.query(`SELECT state FROM workflow_execution WHERE transaction_id = $1`, [transactionId])
    )
    summary.workflowFinalStates = rows.map((row) => row.state)
    if (!rows.length || rows.some((row) => row.state !== "done")) {
      throw new Error(`Unexpected final execution state ${JSON.stringify(rows)}.`)
    }
    return `result ${JSON.stringify(result)}, execution state ${rows.map((row) => row.state).join(",")}`
  })

  // Locks -------------------------------------------------------------------------
  phase("locks")
  const lockKey = `mp-lock-${runId}`
  await check("Two processes contend for one lock at the same time and exactly one gets it", async () => {
    const one = startAction("exec-lock-1", "lock-hold", [lockKey, "owner-1"])
    const two = startAction("exec-lock-2", "lock-hold", [lockKey, "owner-2"])
    const outcome = (handle) =>
      waitUntil(
        () => handle.markers().find((m) => ["lock-acquired", "lock-rejected"].includes(m.kind)),
        "a lock outcome",
        { timeout: 120_000 }
      )
    const [first, second] = await Promise.all([outcome(one), outcome(two)])
    const kinds = [first.kind, second.kind].sort()
    if (kinds.join() !== "lock-acquired,lock-rejected") {
      throw new Error(`Outcomes were ${kinds.join(" and ")}.`)
    }
    const winner = first.kind === "lock-acquired" ? one : two
    summary.lockWinner = winner === one ? "exec-lock-1" : "exec-lock-2"
    const held = await redis.exists(`medusa_lock:${lockKey}`)
    if (!held) throw new Error("Redis holds no medusa_lock key for the winner.")

    const { markers } = await runAction("exec-lock-3", "lock-try", [lockKey, "owner-3"])
    if (!markers.some((m) => m.kind === "lock-rejected")) {
      throw new Error("A third contender was not refused while the owner held the lock.")
    }

    winner.release()
    await winner.marker("lock-released")
    await Promise.all([one.exited, two.exited])
    if (await redis.exists(`medusa_lock:${lockKey}`)) throw new Error("The lock key remains after the release.")

    const after = await runAction("exec-lock-4", "lock-try", [lockKey, "owner-4"])
    if (!after.markers.some((m) => m.kind === "lock-acquired")) {
      throw new Error("The lock was not available after the owner released it.")
    }
    return `${summary.lockWinner} won, a third contender was refused, a fourth got it after the release`
  })

  // Final state -----------------------------------------------------------------------
  phase("final state")
  await check("All three processes are up and healthy after the sequence", async () => {
    for (const p of processes) if (!(await p.healthy())) throw new Error(`${p.tag} does not answer /health.`)
    await sessionStillWorks(api.a, "at the end")
    await sessionStillWorks(api.b, "at the end")
  })
}

let exitCode = 0
try {
  await main()
} catch (error) {
  note(`The check stopped early: ${error.message}`)
  results.push({ phase: phaseName, name: "The check ran to its end", ok: false, detail: error.message })
}

// Final-state summary -------------------------------------------------------------
try {
  const keys = await allKeys().catch((error) => {
    note(`Could not read the final Redis keys: ${error.message}`)
    return null
  })
  const markers = logLines.map((line) => parseMarker(line.text)).filter(Boolean)
  const runs = subscriberRuns(markers)
  const customers = await withDatabase(databaseUrl, async (client) => {
    const { rows } = await client.query(
      `SELECT count(*)::int AS customers FROM customer WHERE email LIKE $1`,
      [`mp-${runId}-%`]
    )
    return rows[0].customers
  }).catch((error) => {
    note(`Could not read the final customer count: ${error.message}`)
    return null
  })
  Object.assign(summary, {
    finishedAt: new Date().toISOString(),
    processes: processes.map((p) => ({
      tag: p.tag,
      mode: p.mode,
      port: p.port,
      generations: p.history,
    })),
    redis: { database: redisTarget.database, keyFamilies: keys && countKeyFamilies(keys), totalKeys: keys?.length ?? null },
    database: { name: databaseName, customersCreatedByCheck: customers },
    subscriberRuns: runs,
    results,
  })
  const publishedBy = [
    ...new Set(logLines.filter((line) => line.text.includes("Publication published event_id=")).map((line) => line.tag)),
  ]
  summary.publication = {
    ...summary.publication,
    deliveries: deliveries.map(({ topic, messageId, eventId }) => ({ topic, messageId, eventId })),
    publishedBy,
  }
  if (publishedBy.some((tag) => tag !== "worker")) {
    results.push({ phase: "final state", name: "Only the worker published", ok: false, detail: publishedBy.join(", ") })
  }
  // With the emulator, no process may look for Google Cloud credentials.
  const probes = [...new Set(logLines.filter((line) => line.text.includes("MetadataLookupWarning")).map((line) => line.tag))]
  if (probes.length) {
    results.push({
      phase: "final state",
      name: "No process probed the Compute Engine metadata server",
      ok: false,
      detail: probes.join(", "),
    })
  }
  const everyRunOnWorker = Object.values(runs).every((list) => list.every((name) => name === "worker"))
  if (!everyRunOnWorker) {
    results.push({ phase: "final state", name: "Every subscriber run happened on the worker", ok: false, detail: JSON.stringify(runs) })
  }
  await writeFile(join(outputDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`)
  await writeFile(join(outputDir, "summary.md"), `${renderResults(results)}\n`)

  console.log("\nProcesses")
  for (const p of summary.processes) {
    console.log(
      `  ${p.tag.padEnd(8)} ${p.mode.padEnd(7)} port ${p.port}  ` +
        p.generations.map((g) => `gen${g.generation}:pid ${g.pid} ${g.stop ?? "-"}`).join(" -> ")
    )
  }
  console.log(`\nRedis database ${summary.redis.database}: ${keys ? `${keys.length} keys ${JSON.stringify(summary.redis.keyFamilies)}` : "keys not read"}`)
  console.log(`PostgreSQL ${databaseName}: ${customers === null ? "customers not read" : `${customers} customers created by the check`}`)
  console.log(`Subscriber runs: ${Object.keys(runs).length} customers, all on the worker: ${everyRunOnWorker}`)
  console.log(`\n${renderResults(results)}`)
  console.log(`\nLogs and summary: ${outputDir}`)
} catch (error) {
  console.error(`Could not write the summary: ${error.message}`)
  exitCode = 1
}

if (results.some((result) => !result.ok)) exitCode = 1
await cleanup()
process.exit(exitCode)
