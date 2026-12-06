// Build the release images and record their digests.
//
// Usage:
//   node scripts/build-release-images.mjs backend
//   node scripts/build-release-images.mjs storefront
//   node scripts/build-release-images.mjs backend storefront
//
// The script builds each named target of the repository Dockerfile with
// `docker buildx build` for one platform, linux/amd64 by default, because the
// GKE nodes are x86-64. It loads each image into the local Docker engine and
// also pushes it with RELEASE_PUSH=1. It then writes the image reference,
// digest, size and the public build values to release-images.json in the
// output directory.
//
// Image names. The default repository is the Artifact Registry repository of
// the project:
//   <RELEASE_REGION>-docker.pkg.dev/<RELEASE_PROJECT>/<RELEASE_REPOSITORY>
//   RELEASE_REGION      default us-central1
//   RELEASE_PROJECT     default b2b-starter-48a
//   RELEASE_REPOSITORY  default b2b-starter
//   RELEASE_REGISTRY    replaces the whole repository path, for example a
//                       local name such as `b2b-local`
// The images are <repository>/backend:<tag> and <repository>/storefront:<tag>.
//   RELEASE_TAG         default the first 12 characters of the commit, with
//                       `-dirty` when the checkout has uncommitted changes.
//                       A change to the release record
//                       infra/kubernetes/release.env does not count: no image
//                       holds that file, and the operator writes the backend
//                       image to it before the storefront build.
//   RELEASE_PLATFORM    default linux/amd64
//   RELEASE_OUTPUT_DIR  default a new temporary directory
//   RELEASE_PUSH=1      also push each image after it is loaded and checked.
//                       The caller must be signed in to the registry. The
//                       script never stores credentials. It refuses to push
//                       from a checkout with uncommitted changes unless
//                       RELEASE_ALLOW_DIRTY=1.
//
// The storefront build embeds these public values in the image (the
// publishable key is a browser value, not a secret):
//   NEXT_PUBLIC_MEDUSA_BACKEND_URL      public API URL used by the browser
//   NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY  publishable key of the sales channel
//   NEXT_PUBLIC_BASE_URL                public storefront URL
//   NEXT_PUBLIC_DEFAULT_REGION          default gb
// The storefront build does not read the API: catalog pages render on their
// first request. So the build does not need a network path to the API.
//
// Before the storefront build, the script requests /store/regions from the
// public API URL with the publishable key and stops unless a region serves
// NEXT_PUBLIC_DEFAULT_REGION, so a wrong URL, key or region does not get into
// an image. A busy API does not stop the release: the probe tries again after
// HTTP 429, 502, 503 or 504, a network error or a timeout, and waits as
// Retry-After tells it to. It stops trying after
//   RELEASE_API_PROBE_TIMEOUT_SECONDS   default 180
// RELEASE_SKIP_API_PROBE=1 skips the probe.
//
// No longer used: MEDUSA_BACKEND_URL (the API address for the build),
// RELEASE_BUILD_NETWORK (the build network) and
// RELEASE_ALLOW_STATIC_PATH_FAILURES. The script ignores them and prints a
// notice, so a command line that still sets them works as before.
// Do not pass a secret to this script. The images hold no secret: every
// runtime secret comes from the container environment.

import { spawn, execFileSync } from "node:child_process"
import { createWriteStream } from "node:fs"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const checkout = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const env = process.env
const targets = process.argv.slice(2)
const knownTargets = ["backend", "storefront"]

function usage(message) {
  console.error(message)
  console.error("Usage: node scripts/build-release-images.mjs backend|storefront ...")
  process.exit(2)
}

if (!targets.length) usage("Name at least one target.")
for (const target of targets) {
  if (!knownTargets.includes(target)) usage(`Unknown target "${target}".`)
}
if (new Set(targets).size !== targets.length) usage("Name each target once.")

const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" }).trim()
const revision = git("rev-parse", "HEAD")
// The release record names the images of a release. No image holds it, so a
// change to it does not change what the build produces.
const releaseRecord = "infra/kubernetes/release.env"
const dirty = git("status", "--porcelain", "--", ".", `:(exclude)${releaseRecord}`).length > 0

const registry =
  env.RELEASE_REGISTRY ||
  `${env.RELEASE_REGION || "us-central1"}-docker.pkg.dev/` +
    `${env.RELEASE_PROJECT || "b2b-starter-48a"}/${env.RELEASE_REPOSITORY || "b2b-starter"}`
const tag = env.RELEASE_TAG || `${revision.slice(0, 12)}${dirty ? "-dirty" : ""}`
const platform = env.RELEASE_PLATFORM || "linux/amd64"
const push = env.RELEASE_PUSH === "1"
const skipApiProbe = env.RELEASE_SKIP_API_PROBE === "1"
const apiProbeTimeoutSeconds = Number(env.RELEASE_API_PROBE_TIMEOUT_SECONDS || 180)
if (!Number.isFinite(apiProbeTimeoutSeconds) || apiProbeTimeoutSeconds <= 0) {
  usage("RELEASE_API_PROBE_TIMEOUT_SECONDS must be a positive number of seconds.")
}
const retiredSettings = [
  "MEDUSA_BACKEND_URL",
  "RELEASE_BUILD_NETWORK",
  "RELEASE_ALLOW_STATIC_PATH_FAILURES",
].filter((name) => env[name] !== undefined)
// A pushed image must come from a commit, so that its tag and revision label
// name the source that built it.
if (push && dirty && env.RELEASE_ALLOW_DIRTY !== "1") {
  usage(
    "RELEASE_PUSH=1 needs a clean checkout. Commit the changes, or set " +
      "RELEASE_ALLOW_DIRTY=1 to push an image of uncommitted changes."
  )
}
const outputDir = env.RELEASE_OUTPUT_DIR
  ? resolve(env.RELEASE_OUTPUT_DIR)
  : await mkdtemp(join(tmpdir(), "release-images-"))
await mkdir(outputDir, { recursive: true })

// Public storefront build values. A missing value stops the script before
// any build starts.
function storefrontBuild() {
  const values = {
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: env.NEXT_PUBLIC_MEDUSA_BACKEND_URL,
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY,
    NEXT_PUBLIC_BASE_URL: env.NEXT_PUBLIC_BASE_URL,
    NEXT_PUBLIC_DEFAULT_REGION: env.NEXT_PUBLIC_DEFAULT_REGION || "gb",
  }
  const missing = Object.entries(values)
    .filter(([, value]) => !value)
    .map(([name]) => name)
  if (missing.length) usage(`The storefront build needs ${missing.join(", ")}.`)
  if (!/^pk_\w+$/.test(values.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY)) {
    usage("NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY must be a publishable key (pk_...).")
  }
  return { publicValues: values }
}
const storefront = targets.includes("storefront") ? storefrontBuild() : null
if (storefront && retiredSettings.length) {
  console.log(
    `Ignoring ${retiredSettings.join(", ")}: the storefront build does not read the API.`
  )
}

function run(command, args, log) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] })
    const stream = createWriteStream(log, { flags: "a" })
    stream.write(`$ ${command} ${args.join(" ")}\n`)
    const chunks = []
    for (const output of [child.stdout, child.stderr]) {
      output.on("data", (chunk) => {
        chunks.push(chunk)
        stream.write(chunk)
      })
    }
    child.once("error", fail)
    child.once("close", (code) => {
      stream.end(() => {
        const output = Buffer.concat(chunks).toString("utf8")
        if (code === 0) done(output)
        else fail(new Error(`${command} ${args[0]} exited with status ${code}. See ${log}.`))
      })
    })
  })
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

// HTTP statuses of a busy or restarting API. The probe tries again after them.
const busyStatuses = new Set([429, 502, 503, 504])

// Seconds to wait before the next attempt: the Retry-After header in seconds
// or as a date, else a backoff of 1, 2, 4, 8 and then 10 seconds.
function retryDelaySeconds(response, attempt) {
  const header = response?.headers.get("retry-after")
  if (header) {
    const seconds = /^\d+$/.test(header.trim())
      ? Number(header)
      : (Date.parse(header) - Date.now()) / 1000
    if (Number.isFinite(seconds)) return Math.min(Math.max(seconds, 1), 30)
  }
  return Math.min(2 ** (attempt - 1), 10)
}

// Check that the public API URL answers with the publishable key and serves
// the default region, so a wrong URL, key or region stops the release before
// the build embeds it in the client bundle. A busy API delays the probe, but
// does not stop it.
async function probeApi() {
  const { NEXT_PUBLIC_MEDUSA_BACKEND_URL: apiUrl, NEXT_PUBLIC_DEFAULT_REGION: region } =
    storefront.publicValues
  const url = `${apiUrl.replace(/\/$/, "")}/store/regions?limit=100`
  const deadline = Date.now() + apiProbeTimeoutSeconds * 1000
  let lastProblem
  for (let attempt = 1; ; attempt++) {
    // One attempt waits at most 15 s, and never past the time limit of the
    // probe. The timeout covers the headers and the body.
    const attemptMs = Math.max(1, Math.min(15_000, deadline - Date.now()))
    let response = null
    let body = null
    try {
      response = await fetch(url, {
        headers: {
          "x-publishable-api-key": storefront.publicValues.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY,
        },
        signal: AbortSignal.timeout(attemptMs),
      })
      // Read the body in the same attempt and under the same timeout: a
      // connection that drops during the body is tried again, as one that
      // drops before the headers.
      if (response.ok) body = await response.text()
    } catch (error) {
      lastProblem = response
        ? `could not read the response of ${url}: ${error.message}`
        : `could not reach ${url}: ${error.message}`
    }
    if (body !== null) {
      let regions
      try {
        regions = JSON.parse(body)?.regions ?? []
      } catch {
        throw new Error(`The API probe got a response from ${url} that is not JSON.`)
      }
      const countries = regions.flatMap((r) => (r.countries ?? []).map((c) => c.iso_2))
      if (!countries.includes(region)) {
        throw new Error(`No region of ${url} serves the default region "${region}".`)
      }
      return { url, status: response.status, regions: regions.length, attempts: attempt }
    }
    if (response && !response.ok) {
      if (!busyStatuses.has(response.status)) {
        throw new Error(`The API probe got HTTP ${response.status} from ${url}.`)
      }
      await response.body?.cancel()
      lastProblem = `got HTTP ${response.status} from ${url}`
    }
    const wait = retryDelaySeconds(response?.ok ? null : response, attempt)
    if (Date.now() + wait * 1000 > deadline) {
      throw new Error(
        `The API probe ${lastProblem} after ${attempt} attempt${attempt === 1 ? "" : "s"} in ` +
          `${apiProbeTimeoutSeconds} s. Set RELEASE_SKIP_API_PROBE=1 to build without it.`
      )
    }
    console.log(`API probe ${lastProblem}. Trying again in ${wait} s.`)
    await delay(wait * 1000)
  }
}

function buildArgs(target, image, metadataFile, output) {
  const args = [
    "buildx",
    "build",
    "--progress",
    "plain",
    "--platform",
    platform,
    "--target",
    target,
    "--tag",
    image,
    // One plain image manifest per platform, so the recorded digest is the
    // digest that a Deployment references.
    "--provenance=false",
    "--sbom=false",
    "--label",
    `org.opencontainers.image.revision=${revision}`,
    "--label",
    "org.opencontainers.image.source=https://github.com/yegeb/b2b-starter",
    "--metadata-file",
    metadataFile,
    output,
  ]
  if (target === "storefront") {
    for (const [name, value] of Object.entries(storefront.publicValues)) {
      args.push("--build-arg", `${name}=${value}`)
    }
  }
  args.push(checkout)
  return args
}

// Build and load the image, check it, and push that same image only after
// the checks pass.
async function build(target) {
  const image = `${registry}/${target}:${tag}`
  const log = join(outputDir, `${target}-build.log`)
  const metadataFile = join(outputDir, `${target}-metadata.json`)
  await rm(metadataFile, { force: true })

  const started = Date.now()
  await run("docker", buildArgs(target, image, metadataFile, "--load"), log)
  const metadata = JSON.parse(await readFile(metadataFile, "utf8"))
  const record = {
    target,
    image,
    digest: metadata["containerimage.digest"],
    platform,
    revision,
    dirty,
    pushed: false,
    buildSeconds: Math.round((Date.now() - started) / 1000),
  }
  const inspect = await run(
    "docker",
    ["image", "inspect", "--format", "{{.Id}} {{.Size}} {{.Os}}/{{.Architecture}}", image],
    log
  )
  const [imageId, size, inspectedPlatform] = inspect.trim().split(/\s+/)
  if (inspectedPlatform !== platform) {
    throw new Error(`${image} has platform ${inspectedPlatform}, not ${platform}.`)
  }
  // `docker image inspect` reports the compressed content size on the
  // containerd image store and the unpacked size on the classic store.
  const driver = await run("docker", ["info", "--format", "{{.Driver}}"], log)
  Object.assign(record, {
    imageId,
    inspectSizeBytes: Number(size),
    storageDriver: driver.trim(),
  })

  if (target === "storefront") {
    Object.assign(record, {
      publicBuildValues: storefront.publicValues,
      apiProbe: storefront.probe,
    })
  }

  // Push the loaded image that passed the checks, not a second build. The
  // registry digest is the repository digest that the push recorded.
  if (push) {
    await run("docker", ["push", image], log)
    const repoDigests = JSON.parse(
      await run("docker", ["image", "inspect", "--format", "{{json .RepoDigests}}", image], log)
    )
    const repository = image.slice(0, image.lastIndexOf(":"))
    const pushed = repoDigests.find((ref) => ref.startsWith(`${repository}@`))
    if (!pushed) throw new Error(`The push of ${image} recorded no digest in ${repository}.`)
    Object.assign(record, { digest: pushed.slice(repository.length + 1), pushed: true })
  }
  return record
}

const images = []
try {
  if (storefront && !skipApiProbe) {
    storefront.probe = await probeApi()
    console.log(`API probe: ${storefront.probe.url} answered with the default region.`)
  }
  for (const target of targets) {
    console.log(`Building ${target} for ${platform}.`)
    const record = await build(target)
    images.push(record)
    console.log(`- ${record.image}`)
    console.log(`  digest ${record.digest}${record.pushed ? " (pushed)" : ""}`)
    if (record.inspectSizeBytes) {
      const size = (record.inspectSizeBytes / 1e6).toFixed(1)
      console.log(`  size ${size} MB (docker image inspect, ${record.storageDriver})`)
    }
  }
} catch (error) {
  console.error(`FAIL: ${error.message}`)
  process.exitCode = 1
} finally {
  const summary = join(outputDir, "release-images.json")
  await writeFile(summary, `${JSON.stringify({ images }, null, 2)}\n`)
  console.log(`Logs and summary: ${outputDir}`)
}
