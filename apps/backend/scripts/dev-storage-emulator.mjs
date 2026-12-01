// Start the local Cloud Storage emulator of `pnpm dev` (CMPE 48A task I5).
//
// The backend stores every File Module file in Cloud Storage, so Admin
// uploads, media dialogs, product imports and product exports need buckets.
// When `.env` names an emulator on this machine with CLOUD_STORAGE_EMULATOR_HOST,
// this script starts fake-gcs-server in Docker if it does not answer, and
// creates each bucket that `.env` names. The emulator keeps its objects in the
// `b2b-dev-storage` Docker volume, so uploaded images stay after a restart.
//
// Without an emulator host or a bucket, the script does nothing. When Docker
// is not available, it prints a warning, and the backend starts without file
// uploads.

import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"

const CONTAINER = "b2b-dev-storage-emulator"
const VOLUME = "b2b-dev-storage"
const IMAGE =
  "fsouza/fake-gcs-server:1.56.1@sha256:797ce226d62f947c009dc40246b30cfb456b8473d8241407f9d6f2c04e4d69ef"
// fake-gcs-server answers object and signed URLs only on its public host,
// which must be the configured hostname. It does not answer them on an IPv6
// host, so the script starts it only for these hosts.
const LOOPBACK = new Set(["127.0.0.1", "localhost"])

const envFile = new URL("../.env", import.meta.url)
if (existsSync(envFile)) process.loadEnvFile(envFile)

const warn = (message) =>
  console.warn(`[storage emulator] ${message} File uploads fail until it runs.`)

const host = process.env.CLOUD_STORAGE_EMULATOR_HOST?.trim()
const buckets = [
  "CLOUD_STORAGE_ORIGINALS_BUCKET",
  "CLOUD_STORAGE_CATALOG_BUCKET",
  "CLOUD_STORAGE_FILES_BUCKET",
  "CLOUD_STORAGE_IMAGE_RESULTS_BUCKET",
]
  .map((name) => process.env[name]?.trim())
  .filter(Boolean)

const origin = `http://${host}`

const answers = async () => {
  try {
    const response = await fetch(`${origin}/storage/v1/b`, {
      signal: AbortSignal.timeout(2_000),
    })
    return response.ok
  } catch {
    return false
  }
}

const docker = (args) =>
  spawnSync("docker", args, { encoding: "utf8", stdio: "pipe" })

const start = () => {
  const { hostname, port } = new URL(origin)
  if (!LOOPBACK.has(hostname) || !port) {
    return `No emulator answers at ${host}.`
  }
  const existing = docker(["container", "inspect", CONTAINER])
  if (existing.error) {
    return `Docker is not available to start the emulator at ${host}.`
  }
  const result =
    existing.status === 0
      ? docker(["start", CONTAINER])
      : docker([
          "run",
          "--detach",
          "--name",
          CONTAINER,
          "--publish",
          `127.0.0.1:${port}:${port}`,
          "--volume",
          `${VOLUME}:/storage`,
          IMAGE,
          "-scheme",
          "http",
          "-port",
          port,
          "-external-url",
          origin,
          "-public-host",
          hostname,
        ])
  if (result.status !== 0) {
    return `Docker could not start ${CONTAINER}: ${result.stderr.trim()}`
  }
  return null
}

const waitUntilReady = async () => {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (await answers()) return true
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  return false
}

const createBucket = async (name) => {
  const response = await fetch(`${origin}/storage/v1/b`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name }),
  })
  // 409: the bucket exists from an earlier run.
  if (!response.ok && response.status !== 409) {
    throw new Error(
      `creating bucket ${name} returned ${response.status}: ${await response.text()}`
    )
  }
}

const main = async () => {
  if (!host || buckets.length === 0) return
  if (!(await answers())) {
    const problem = start()
    if (problem) return warn(problem)
    if (!(await waitUntilReady())) {
      return warn(`The emulator at ${host} did not answer within 30 seconds.`)
    }
    console.log(`[storage emulator] Started ${CONTAINER} at ${origin}.`)
  }
  for (const bucket of buckets) await createBucket(bucket)
  console.log(`[storage emulator] Buckets ready: ${buckets.join(", ")}.`)
}

await main().catch((error) => warn(`Setup failed: ${error.message}.`))
