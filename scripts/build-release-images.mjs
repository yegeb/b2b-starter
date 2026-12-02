// Build the release images and record their digests.
//
// Usage:
//   node scripts/build-release-images.mjs backend
//   node scripts/build-release-images.mjs storefront
//   node scripts/build-release-images.mjs backend storefront
//
// The script builds each named target of the repository Dockerfile with
// `docker buildx build` for one platform, linux/amd64 by default, because the
// GKE nodes are x86-64. It loads each image into the local Docker engine, or
// pushes it with RELEASE_PUSH=1. It then writes the image reference, digest,
// size and the public build values to release-images.json in the output
// directory.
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
//                       `-dirty` when the checkout has uncommitted changes
//   RELEASE_PLATFORM    default linux/amd64
//   RELEASE_OUTPUT_DIR  default a new temporary directory
//   RELEASE_PUSH=1      push instead of load. The caller must be signed in to
//                       the registry. The script never stores credentials.
//
// The storefront build reaches the API to prerender the catalog, so it needs
// these public values (the publishable key is a browser value, not a secret):
//   NEXT_PUBLIC_MEDUSA_BACKEND_URL      public API URL used by the browser
//   NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY  publishable key of the sales channel
//   NEXT_PUBLIC_BASE_URL                public storefront URL
//   NEXT_PUBLIC_DEFAULT_REGION          default gb
//   MEDUSA_BACKEND_URL                  API address for the build, default the
//                                       public API URL
//   RELEASE_BUILD_NETWORK               build network, default `default`.
//                                       Use `host` to reach an API on the
//                                       loopback of a Linux Docker engine.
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
const dirty = git("status", "--porcelain").length > 0

const registry =
  env.RELEASE_REGISTRY ||
  `${env.RELEASE_REGION || "us-central1"}-docker.pkg.dev/` +
    `${env.RELEASE_PROJECT || "b2b-starter-48a"}/${env.RELEASE_REPOSITORY || "b2b-starter"}`
const tag = env.RELEASE_TAG || `${revision.slice(0, 12)}${dirty ? "-dirty" : ""}`
const platform = env.RELEASE_PLATFORM || "linux/amd64"
const push = env.RELEASE_PUSH === "1"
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
  return {
    publicValues: values,
    buildApiUrl: env.MEDUSA_BACKEND_URL || values.NEXT_PUBLIC_MEDUSA_BACKEND_URL,
    network: env.RELEASE_BUILD_NETWORK || "default",
  }
}
const storefront = targets.includes("storefront") ? storefrontBuild() : null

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

async function build(target) {
  const image = `${registry}/${target}:${tag}`
  const log = join(outputDir, `${target}-build.log`)
  const metadataFile = join(outputDir, `${target}-metadata.json`)
  await rm(metadataFile, { force: true })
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
    push ? "--push" : "--load",
  ]
  if (target === "storefront") {
    for (const [name, value] of Object.entries(storefront.publicValues)) {
      args.push("--build-arg", `${name}=${value}`)
    }
    args.push("--build-arg", `MEDUSA_BACKEND_URL=${storefront.buildApiUrl}`)
    args.push("--network", storefront.network)
  }
  args.push(checkout)

  const started = Date.now()
  const output = await run("docker", args, log)
  const metadata = JSON.parse(await readFile(metadataFile, "utf8"))
  const record = {
    target,
    image,
    digest: metadata["containerimage.digest"],
    platform,
    revision,
    dirty,
    pushed: push,
    buildSeconds: Math.round((Date.now() - started) / 1000),
  }
  if (!push) {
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
  }
  if (target === "storefront") {
    const failures = [...output.matchAll(/Failed to generate static paths for ([^:]+):/g)]
    record.publicBuildValues = storefront.publicValues
    record.buildApiUrl = storefront.buildApiUrl
    record.buildNetwork = storefront.network
    record.staticPathFailures = failures.map((match) => match[1])
  }
  return record
}

const images = []
try {
  for (const target of targets) {
    console.log(`Building ${target} for ${platform}.`)
    const record = await build(target)
    images.push(record)
    console.log(`- ${record.image}`)
    console.log(`  digest ${record.digest}`)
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
