// Run the shell steps of the local container preview guide against a stub
// Docker engine, and check that the cleanup removes every resource that the
// guide creates. Run with: node --test tests/local-container-preview-doc.test.mjs

import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, relative } from "node:path"
import { after, test } from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("..", import.meta.url))
const guidePath = join(repoRoot, "docs/local-container-preview.md")

// The stub Docker engine keeps its state in a JSON file. It fails the way
// Docker does when a command refers to a missing resource or removes a
// resource that is still in use.
const stubDocker = String.raw`
import { readFileSync, writeFileSync, appendFileSync } from "node:fs"

const [statePath, logPath, ...args] = process.argv.slice(2)
const state = JSON.parse(readFileSync(statePath, "utf8"))
appendFileSync(logPath, JSON.stringify(["docker", ...args]) + "\n")

const fail = (message) => {
  console.error("stub docker: " + message)
  process.exit(1)
}

// With stopAtImage, the words after the first positional word are the
// container command, as docker run reads them.
const parse = (rest, valueFlags, booleanFlags, stopAtImage = false) => {
  const flags = {}
  const positional = []
  for (let i = 0; i < rest.length; i++) {
    const word = rest[i]
    if (stopAtImage && positional.length > 0) {
      positional.push(word)
    } else if (valueFlags.includes(word)) {
      if (i + 1 >= rest.length) fail("missing value for " + word)
      ;(flags[word] ??= []).push(rest[++i])
    } else if (booleanFlags.includes(word)) {
      flags[word] = true
    } else if (word.startsWith("-")) {
      fail("unknown flag " + word)
    } else {
      positional.push(word)
    }
  }
  return { flags, positional }
}

const imageExists = (image) =>
  state.images.includes(image) || state.pulled.includes(image)

const [command, ...rest] = args

if (command === "network" && rest[0] === "create") {
  const { positional } = parse(rest.slice(1), [], [])
  if (positional.length !== 1) fail("network create needs one name")
  if (state.networks.includes(positional[0])) fail("network exists")
  state.networks.push(positional[0])
} else if (command === "network" && rest[0] === "rm") {
  const { positional } = parse(rest.slice(1), [], [])
  if (positional.length === 0) fail("network rm needs a name")
  for (const name of positional) {
    if (!state.networks.includes(name)) fail("no such network " + name)
    if (state.containers.some((container) => container.network === name)) {
      fail("network " + name + " has active endpoints")
    }
    state.networks = state.networks.filter((network) => network !== name)
  }
} else if (command === "run") {
  const { flags, positional } = parse(
    rest,
    ["--name", "--network", "-e", "-p", "-v"],
    ["-d", "--rm"],
    true
  )
  const [image] = positional
  if (!image) fail("run needs an image")
  const network = flags["--network"]?.[0]
  if (network?.startsWith("container:")) {
    const owner = network.slice("container:".length)
    if (!state.containers.some((container) => container.name === owner)) {
      fail("no such container " + owner)
    }
  } else if (network && !state.networks.includes(network)) {
    fail("no such network " + network)
  }
  if (!imageExists(image)) {
    if (image.includes(":")) state.pulled.push(image)
    else fail("no such image " + image)
  }
  const name = flags["--name"]?.[0]
  if (name && state.containers.some((container) => container.name === name)) {
    fail("container name in use " + name)
  }
  if (!flags["--rm"]) {
    state.containers.push({
      name: name ?? "anonymous container of " + image,
      image,
      network,
    })
  }
} else if (command === "build") {
  const { flags, positional } = parse(
    rest,
    ["--target", "--network", "--build-arg", "-t"],
    []
  )
  if (positional.length !== 1) fail("build needs one context")
  const network = flags["--network"]?.[0]
  if (network !== undefined && !["default", "host"].includes(network)) {
    fail("build network must be default or host")
  }
  for (const arg of flags["--build-arg"] ?? []) {
    if (!/^[A-Z_]+=.+/.test(arg)) fail("empty build argument " + arg)
  }
  for (const tag of flags["-t"] ?? []) {
    if (!state.images.includes(tag)) state.images.push(tag)
  }
} else if (command === "exec") {
  const [name, ...execArgs] = rest
  if (!state.containers.some((container) => container.name === name)) {
    fail("no such container " + name)
  }
  if (execArgs[0] === "psql") process.stdout.write("pk_stub_publishable\n")
} else if (command === "rm") {
  const { positional } = parse(rest, [], ["-f"])
  if (positional.length === 0) fail("rm needs a name")
  for (const name of positional) {
    if (!state.containers.some((container) => container.name === name)) {
      fail("no such container " + name)
    }
    state.containers = state.containers.filter(
      (container) => container.name !== name
    )
  }
} else if (command === "rmi") {
  const { positional } = parse(rest, [], [])
  if (positional.length === 0) fail("rmi needs a name")
  for (const image of positional) {
    if (!imageExists(image)) fail("no such image " + image)
    if (state.containers.some((container) => container.image === image)) {
      fail("image " + image + " is used by a container")
    }
    state.images = state.images.filter((tag) => tag !== image)
    state.pulled = state.pulled.filter((tag) => tag !== image)
  }
} else {
  fail("unsupported command " + args.join(" "))
}

writeFileSync(statePath, JSON.stringify(state))
`

const workDir = mkdtempSync(join(tmpdir(), "preview-guide-"))
after(() => rmSync(workDir, { recursive: true, force: true }))

const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`

// Runs the guide's shell blocks in order, as one shell session, with stub
// docker, curl, pnpm and node commands first on PATH.
const runGuide = (guide) => {
  // The shell reports the resolved path in $PWD, for example /private/var
  // instead of /var on macOS.
  const dir = realpathSync(mkdtempSync(join(workDir, "run-")))
  const binDir = join(dir, "bin")
  const statePath = join(dir, "state.json")
  const logPath = join(dir, "calls.log")
  const stubPath = join(dir, "docker-stub.mjs")
  mkdirSync(binDir)
  writeFileSync(
    statePath,
    JSON.stringify({ containers: [], networks: [], images: [], pulled: [] })
  )
  writeFileSync(logPath, "")
  writeFileSync(stubPath, stubDocker)

  const executable = (name, body) => {
    const path = join(binDir, name)
    writeFileSync(path, `#!/bin/sh\n${body}\n`)
    chmodSync(path, 0o755)
  }
  executable(
    "docker",
    `exec ${quote(process.execPath)} ${quote(stubPath)} ${quote(statePath)} ${quote(logPath)} "$@"`
  )
  executable(
    "curl",
    `exec ${quote(process.execPath)} -e 'require("node:fs").appendFileSync(process.argv[1], JSON.stringify(["curl", ...process.argv.slice(2)]) + "\\n")' ${quote(logPath)} "$@"`
  )
  for (const name of ["pnpm", "node"]) {
    executable(
      name,
      `printf '%s\\n' "$(printf '%s ' ${name} "$@")" >> ${quote(logPath)}`
    )
  }

  const script = [...guide.matchAll(/^```sh\n([\s\S]*?)^```$/gm)]
    .map(([, block]) => block)
    .join("\n")
  const result = spawnSync("sh", ["-eu", "-c", script], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: `${binDir}:${process.env.PATH}`, HOME: dir },
  })

  return {
    dir,
    status: result.status,
    stderr: result.stderr,
    state: JSON.parse(readFileSync(statePath, "utf8")),
    calls: readFileSync(logPath, "utf8").split("\n").filter(Boolean),
  }
}

const guide = readFileSync(guidePath, "utf8").replaceAll("\r\n", "\n")
const run = runGuide(guide)

test("the guide's commands run in order without an error", () => {
  assert.equal(run.status, 0, run.stderr)
})

const jsonCalls = (calls, tool) =>
  calls
    .filter((line) => line.startsWith("["))
    .map((line) => JSON.parse(line))
    .filter(([name]) => name === tool)

test("the guide creates the preview containers, network and images", () => {
  const dockerCalls = jsonCalls(run.calls, "docker")
  const named = (command, flag) =>
    dockerCalls
      .filter(([, sub]) => sub === command)
      .flatMap((call) => {
        const index = call.indexOf(flag)
        return index >= 0 ? [call[index + 1]] : []
      })
      .sort()

  assert.deepEqual(named("run", "--name"), [
    "b2b-preview-api",
    "b2b-preview-db",
    "b2b-preview-proxy",
    "b2b-preview-storage",
    "b2b-preview-storefront",
  ])
  assert.deepEqual(named("network", "create"), ["b2b-preview-net"])
  assert.deepEqual(named("build", "-t"), [
    "b2b-preview-backend",
    "b2b-preview-storefront",
  ])
})

const runCall = (name) =>
  jsonCalls(run.calls, "docker").find(
    (call) => call[1] === "run" && call[call.indexOf("--name") + 1] === name
  )
const flagValues = (call, flag) =>
  call.flatMap((word, index) => (call[index - 1] === flag ? [word] : []))
const runEnv = (call) =>
  Object.fromEntries(
    flagValues(call, "-e").map((pair) => pair.split(/=(.*)/s).slice(0, 2))
  )

test("the guide creates the File Module buckets that the backend uses on its emulator", () => {
  const api = runCall("b2b-preview-api")
  const env = runEnv(api)
  const emulator = `http://${env.CLOUD_STORAGE_EMULATOR_HOST}`
  assert.ok(
    api.includes(`127.0.0.1:${new URL(emulator).port}:${new URL(emulator).port}`),
    "the backend container publishes the emulator port on loopback"
  )

  const created = jsonCalls(run.calls, "curl").map((call) => {
    assert.equal(call[call.indexOf("-X") + 1], "POST")
    assert.equal(call.at(-1), `${emulator}/storage/v1/b`)
    return JSON.parse(call[call.indexOf("-d") + 1]).name
  })
  assert.deepEqual(created.sort(), [
    env.CLOUD_STORAGE_CATALOG_BUCKET,
    env.CLOUD_STORAGE_FILES_BUCKET,
  ].sort())
})

// In production mode, Medusa marks the Admin session cookie Secure and sets it
// only for a request that arrives over HTTPS. The guide must keep the image in
// production mode and send every browser request to the API through the proxy
// that forwards X-Forwarded-Proto: https.
test("the guide serves the API in production mode behind the forwarding proxy", () => {
  const api = runCall("b2b-preview-api")
  const env = runEnv(api)
  assert.equal(env.NODE_ENV, undefined, "the image sets NODE_ENV=production")

  const adminUrl = new URL(env.ADMIN_CORS)
  assert.equal(adminUrl.hostname, "localhost")
  const published = flagValues(api, "-p").map((binding) => binding.split(":"))
  for (const [address] of published) assert.equal(address, "127.0.0.1")
  const proxyPorts = published
    .filter(([, hostPort]) => hostPort === adminUrl.port)
    .map(([, , containerPort]) => containerPort)
  assert.equal(proxyPorts.length, 1, "the Admin URL port is published once")
  assert.ok(
    published.every(([, , containerPort]) => containerPort !== "9000"),
    "the API port 9000 is not published"
  )

  const proxy = runCall("b2b-preview-proxy")
  assert.deepEqual(flagValues(proxy, "--network"), ["container:b2b-preview-api"])
  const [mount] = flagValues(proxy, "-v")
  const [source, target, mode] = mount.split(":")
  assert.ok(source.startsWith(`${run.dir}/`), "the guide mounts a repository file")
  assert.equal(target, "/etc/nginx/nginx.conf")
  assert.equal(mode, "ro")
  const config = readFileSync(join(repoRoot, relative(run.dir, source)), "utf8")
  assert.match(config, new RegExp(`^\\s*listen ${proxyPorts[0]};$`, "m"))
  assert.match(config, /^\s*proxy_pass http:\/\/127\.0\.0\.1:9000;$/m)
  assert.match(config, /^\s*proxy_set_header X-Forwarded-Proto https;$/m)
})

test("the cleanup leaves no preview container, network or image", () => {
  assert.deepEqual(run.state.containers, [])
  assert.deepEqual(run.state.networks, [])
  assert.deepEqual(run.state.images, [])
})

test("the guide keeps the shared PostgreSQL and storage emulator images", () => {
  assert.deepEqual(run.state.pulled.sort(), [
    "fsouza/fake-gcs-server:1.56.1",
    "nginx:1.27.4-alpine",
    "postgres:16-alpine",
  ])
})

test("the guide runs the browser check against the preview", () => {
  assert.ok(
    run.calls.includes("node scripts/verify-local-preview.mjs "),
    run.calls.join("\n")
  )
})

test("a guide without the cleanup step leaves the preview resources", () => {
  const cleanupStep = guide.indexOf("7. Remove the preview.")
  assert.ok(cleanupStep > 0)
  const leftover = runGuide(guide.slice(0, cleanupStep))

  assert.equal(leftover.status, 0, leftover.stderr)
  assert.deepEqual(leftover.state.containers.map(({ name }) => name).sort(), [
    "b2b-preview-api",
    "b2b-preview-db",
    "b2b-preview-proxy",
    "b2b-preview-storage",
    "b2b-preview-storefront",
  ])
  assert.deepEqual(leftover.state.networks, ["b2b-preview-net"])
  assert.deepEqual(leftover.state.images.sort(), [
    "b2b-preview-backend",
    "b2b-preview-storefront",
  ])
})
