// The clean checkout check and the API probe of
// scripts/build-release-images.mjs.
//
// The script runs in a temporary Git repository that holds only the script
// and a release record. The storefront target without its public values
// stops before any Docker command, so the test needs no Docker engine. The
// message tells which check stopped the script.
//
// The probe tests answer the probe from a local HTTP server. Each test ends
// with an answer that stops the script before the build: a region list
// without the default region, or an error.

import { execFileSync, spawn, spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { after, before, test } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
let checkout

const git = (...args) => execFileSync("git", ["-C", checkout, ...args], { encoding: "utf8" })

before(() => {
  checkout = mkdtempSync(join(tmpdir(), "build-release-images-test-"))
  mkdirSync(join(checkout, "scripts"))
  mkdirSync(join(checkout, "infra/kubernetes"), { recursive: true })
  copyFileSync(join(repo, "scripts/build-release-images.mjs"), join(checkout, "scripts/build-release-images.mjs"))
  writeFileSync(join(checkout, "infra/kubernetes/release.env"), "BACKEND_IMAGE=old\n")
  writeFileSync(join(checkout, "README.md"), "test\n")
  git("init", "-q")
  git("add", ".")
  git("-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "core.hooksPath=/dev/null", "commit", "-q", "-m", "init")
})

after(() => rmSync(checkout, { recursive: true, force: true }))

const pushStorefront = () => {
  const env = { ...process.env, RELEASE_PUSH: "1", RELEASE_OUTPUT_DIR: `${checkout}-out` }
  for (const name of [
    "RELEASE_ALLOW_DIRTY",
    "RELEASE_TAG",
    "NEXT_PUBLIC_MEDUSA_BACKEND_URL",
    "NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY",
    "NEXT_PUBLIC_BASE_URL",
  ]) {
    delete env[name]
  }
  return spawnSync(process.execPath, [join(checkout, "scripts/build-release-images.mjs"), "storefront"], {
    encoding: "utf8",
    env,
  })
}

const restore = () => {
  git("checkout", "-q", "--", ".")
  rmSync(`${checkout}-out`, { recursive: true, force: true })
}

test("a changed release record does not make the checkout dirty", () => {
  writeFileSync(join(checkout, "infra/kubernetes/release.env"), "BACKEND_IMAGE=new\n")
  try {
    const result = pushStorefront()
    assert.equal(result.status, 2)
    assert.doesNotMatch(result.stderr, /needs a clean checkout/)
    assert.match(result.stderr, /The storefront build needs NEXT_PUBLIC_MEDUSA_BACKEND_URL/)
  } finally {
    restore()
  }
})

test("another uncommitted change still stops a push", () => {
  writeFileSync(join(checkout, "README.md"), "changed\n")
  try {
    const result = pushStorefront()
    assert.equal(result.status, 2)
    assert.match(result.stderr, /RELEASE_PUSH=1 needs a clean checkout/)
  } finally {
    restore()
  }
})

test("an untracked file still stops a push", () => {
  writeFileSync(join(checkout, "infra/kubernetes/extra.yaml"), "kind: x\n")
  try {
    const result = pushStorefront()
    assert.equal(result.status, 2)
    assert.match(result.stderr, /RELEASE_PUSH=1 needs a clean checkout/)
  } finally {
    rmSync(join(checkout, "infra/kubernetes/extra.yaml"))
    restore()
  }
})

// Start a server that gives the probe the answers in `answers`, one for each
// request, and the last one again after that. Each answer is a function of
// the Node.js request and response.
async function probeServer(answers) {
  const requests = []
  const server = createServer((request, response) => {
    requests.push(request.url)
    answers[Math.min(requests.length, answers.length) - 1](request, response)
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    requests,
    close: () =>
      new Promise((done) => {
        server.close(done)
        server.closeAllConnections()
      }),
  }
}

const json = (status, body, headers = {}) => (_, response) => {
  response.writeHead(status, { "content-type": "application/json", ...headers })
  response.end(JSON.stringify(body))
}
// A region list that does not serve the default region gb.
const otherRegion = json(200, { regions: [{ id: "reg_us", countries: [{ iso_2: "us" }] }] })
const busy = json(503, { message: "The server is busy." }, { "retry-after": "1" })

// Run the storefront target against the probe server. The script runs in a
// child process, so the server in this process can answer it.
function probe(apiUrl, extraEnv = {}) {
  const env = { ...process.env, RELEASE_OUTPUT_DIR: `${checkout}-probe-out` }
  for (const name of Object.keys(env)) {
    if (name.startsWith("RELEASE_") && name !== "RELEASE_OUTPUT_DIR") delete env[name]
  }
  delete env.MEDUSA_BACKEND_URL
  Object.assign(env, {
    NEXT_PUBLIC_MEDUSA_BACKEND_URL: apiUrl,
    NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY: "pk_test",
    NEXT_PUBLIC_BASE_URL: "http://localhost:8000",
    ...extraEnv,
  })
  return new Promise((done, fail) => {
    const child = spawn(
      process.execPath,
      [join(checkout, "scripts/build-release-images.mjs"), "storefront"],
      { env, stdio: ["ignore", "pipe", "pipe"] }
    )
    let stdout = ""
    let stderr = ""
    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("error", fail)
    child.on("close", (status) => {
      rmSync(`${checkout}-probe-out`, { recursive: true, force: true })
      done({ status, stdout, stderr })
    })
  })
}

test("the probe tries again when the connection drops during the response body", async () => {
  const server = await probeServer([
    (request, response) => {
      response.writeHead(200, { "content-type": "application/json", "content-length": "200" })
      response.write('{"regions":[')
      setTimeout(() => request.socket.destroy(), 50)
    },
    otherRegion,
  ])
  try {
    const result = await probe(server.url)
    assert.equal(server.requests.length, 2)
    assert.match(result.stdout, /API probe could not read the response of .*Trying again in 1 s/)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /No region of .* serves the default region "gb"/)
  } finally {
    await server.close()
  }
})

test("the probe waits as Retry-After tells it after HTTP 503", async () => {
  const server = await probeServer([busy, otherRegion])
  try {
    const result = await probe(server.url)
    assert.equal(server.requests.length, 2)
    assert.match(result.stdout, /API probe got HTTP 503 from .*Trying again in 1 s/)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /No region of .* serves the default region "gb"/)
  } finally {
    await server.close()
  }
})

test("an API that stays busy stops the probe after its time limit", async () => {
  const server = await probeServer([busy])
  try {
    const result = await probe(server.url, { RELEASE_API_PROBE_TIMEOUT_SECONDS: "2" })
    assert.equal(result.status, 1)
    assert.match(
      result.stderr,
      /The API probe got HTTP 503 from .* after \d+ attempts in 2 s\. Set RELEASE_SKIP_API_PROBE=1/
    )
    assert.ok(server.requests.length >= 2)
  } finally {
    await server.close()
  }
})

test("an API that never answers stops the probe at its time limit", async () => {
  // The server accepts the request and never sends the headers.
  const server = await probeServer([() => {}])
  try {
    const started = Date.now()
    const result = await probe(server.url, { RELEASE_API_PROBE_TIMEOUT_SECONDS: "1" })
    const seconds = (Date.now() - started) / 1000
    assert.equal(result.status, 1)
    assert.match(result.stderr, /The API probe could not reach .* after 1 attempt in 1 s\./)
    assert.equal(server.requests.length, 1)
    // The process start takes part of this time. The 15 s timeout of one
    // attempt must not apply when the time limit is shorter.
    assert.ok(seconds < 5, `The probe stopped after ${seconds} s.`)
  } finally {
    await server.close()
  }
})

test("another HTTP error stops the probe at once", async () => {
  const server = await probeServer([json(400, { message: "A valid publishable key is required" })])
  try {
    const result = await probe(server.url)
    assert.equal(server.requests.length, 1)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /The API probe got HTTP 400 from/)
  } finally {
    await server.close()
  }
})

test("a complete response that is not JSON stops the probe at once", async () => {
  const server = await probeServer([
    (_, response) => {
      response.writeHead(200, { "content-type": "text/html" })
      response.end("<html>Not the API</html>")
    },
  ])
  try {
    const result = await probe(server.url)
    assert.equal(server.requests.length, 1)
    assert.equal(result.status, 1)
    assert.match(result.stderr, /got a response from .* that is not JSON/)
  } finally {
    await server.close()
  }
})

test("settings that the build no longer uses are ignored with a notice", async () => {
  const server = await probeServer([otherRegion])
  try {
    const result = await probe(server.url, {
      MEDUSA_BACKEND_URL: "http://host.docker.internal:9000",
      RELEASE_BUILD_NETWORK: "host",
      RELEASE_ALLOW_STATIC_PATH_FAILURES: "1",
    })
    assert.match(
      result.stdout,
      /Ignoring MEDUSA_BACKEND_URL, RELEASE_BUILD_NETWORK, RELEASE_ALLOW_STATIC_PATH_FAILURES/
    )
    assert.equal(result.status, 1)
    assert.match(result.stderr, /No region of .* serves the default region "gb"/)
  } finally {
    await server.close()
  }
})
