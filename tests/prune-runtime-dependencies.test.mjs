// Check the backend runtime dependency pruning on a small pnpm deploy layout.
// Run with: node --test tests/prune-runtime-dependencies.test.mjs

import assert from "node:assert/strict"
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, relative } from "node:path"
import { after, test } from "node:test"

import { pruneRuntimeDependencies } from "../apps/backend/scripts/prune-runtime-dependencies.mjs"

const temporary = mkdtempSync(join(tmpdir(), "prune-runtime-dependencies-"))
after(() => rmSync(temporary, { recursive: true, force: true }))

const link = (target, path) => {
  mkdirSync(dirname(path), { recursive: true })
  symlinkSync(relative(dirname(path), target), path)
}

const shim = (bin, name, target) =>
  writeFileSync(
    join(bin, name),
    [
      "#!/bin/sh",
      'basedir=$(dirname "$(echo "$0" | sed -e \'s,\\\\,/,g\')")',
      'if [ -x "$basedir/node" ]; then',
      `  exec "$basedir/node"  "$basedir/${target}" "$@"`,
      "else",
      `  exec node  "$basedir/${target}" "$@"`,
      "fi",
      "",
    ].join("\n")
  )

// Build a deploy directory. `packages` maps "name@version" to its
// dependencies, as "name@version" keys. Every package is also hoisted to the
// top-level node_modules, as shamefully-hoist does.
function layout(name, { dependencies, packages, commands = {} }) {
  const root = join(temporary, name)
  const modules = join(root, "node_modules")
  const store = join(modules, ".pnpm")
  const dir = (key) => {
    const at = key.lastIndexOf("@")
    const pkg = key.slice(0, at)
    return join(store, key.replace("/", "+"), "node_modules", pkg)
  }
  const nameOf = (key) => key.slice(0, key.lastIndexOf("@"))
  for (const key of Object.keys(packages)) {
    mkdirSync(join(dir(key), "bin"), { recursive: true })
    writeFileSync(join(dir(key), "package.json"), JSON.stringify({ name: nameOf(key) }))
    writeFileSync(join(dir(key), "bin", "cli.js"), "")
    link(dir(key), join(modules, nameOf(key)))
  }
  for (const [key, deps] of Object.entries(packages)) {
    const entryModules = join(store, key.replace("/", "+"), "node_modules")
    for (const dep of deps) link(dir(dep), join(entryModules, nameOf(dep)))
  }
  const bin = join(modules, ".bin")
  mkdirSync(bin, { recursive: true })
  for (const [command, pkg] of Object.entries(commands)) {
    shim(bin, command, `../${pkg}/bin/cli.js`)
  }
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({ name: "app", dependencies: Object.fromEntries(dependencies.map((d) => [d, "1"])) })
  )
  return { root, modules, store }
}

const storeEntries = (store) =>
  readdirSync(store)
    .filter((entry) => entry !== "node_modules")
    .sort()

const options = {
  buildOnly: ["vite", "@medusajs/ui"],
  allowedDependents: { bundler: "serve() does not load vite" },
}

test("removes the build-only subtrees and keeps shared runtime packages", () => {
  const { root, modules, store } = layout("prune", {
    dependencies: ["server", "bundler", "@medusajs/ui"],
    packages: {
      "server@1": ["shared@1", "react@1"],
      "bundler@1": ["vite@1", "shared@1"],
      "vite@1": ["esbuild@1", "shared@1"],
      "esbuild@1": [],
      "shared@1": [],
      "@medusajs/ui@1": ["react@1", "icons@1"],
      "icons@1": [],
      "react@1": [],
      "orphan@1": [],
    },
    commands: { server: "server", vite: "vite", esbuild: "esbuild" },
  })

  const result = pruneRuntimeDependencies(root, options)

  assert.deepEqual(storeEntries(store), ["bundler@1", "react@1", "server@1", "shared@1"])
  assert.deepEqual(result.removed.sort(), [
    "@medusajs+ui@1",
    "esbuild@1",
    "icons@1",
    "orphan@1",
    "vite@1",
  ])
  assert.equal(result.kept, 4)
  // Hoisted links to removed packages and the link from bundler to vite go.
  for (const name of ["vite", "esbuild", "icons", "orphan", "@medusajs/ui"]) {
    assert.equal(existsSync(join(modules, name)), false, name)
    assert.throws(() => lstatSync(join(modules, name)), name)
  }
  assert.throws(() => lstatSync(join(store, "bundler@1", "node_modules", "vite")))
  assert.ok(lstatSync(join(store, "bundler@1", "node_modules", "shared")).isSymbolicLink())
  assert.ok(existsSync(join(modules, "server", "package.json")))
  assert.ok(existsSync(join(modules, "react", "package.json")))
  // Only the commands of removed packages go.
  assert.deepEqual(readdirSync(join(modules, ".bin")), ["server"])
  assert.deepEqual(result.commands.sort(), ["esbuild", "vite"])
  assert.equal(result.links, 6)
})

test("stops without changes when a runtime package depends on a build-only package", () => {
  const { root, store } = layout("violation", {
    dependencies: ["server", "bundler"],
    packages: {
      "server@1": ["vite@1"],
      "bundler@1": ["vite@1"],
      "vite@1": [],
      "@medusajs/ui@1": [],
    },
  })
  const before = storeEntries(store)

  assert.throws(() => pruneRuntimeDependencies(root, options), /server -> vite/)
  assert.deepEqual(storeEntries(store), before)
})

test("stops without changes when a build-only package is not installed", () => {
  const { root, store } = layout("missing", {
    dependencies: ["server"],
    packages: { "server@1": [], "vite@1": [] },
  })
  const before = storeEntries(store)

  assert.throws(() => pruneRuntimeDependencies(root, options), /not installed: @medusajs\/ui/)
  assert.deepEqual(storeEntries(store), before)
})

test("stops when a runtime dependency is not installed", () => {
  const { root } = layout("absent", {
    dependencies: ["server", "absent"],
    packages: { "server@1": [], "vite@1": [], "@medusajs/ui@1": [] },
  })

  assert.throws(() => pruneRuntimeDependencies(root, options), /dependency absent is not installed/)
})
