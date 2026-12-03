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

// Build a deploy directory. `packages` maps each store entry, as
// "name@version" with an optional "_peer@version" suffix, to its dependencies,
// as store entry keys. The first entry of each package name is also hoisted to
// the top-level node_modules, as shamefully-hoist does. `files` maps a store
// entry to { path in the package: content }. `packageCommands` maps a store
// entry to { command: target store entry } for the node_modules/.bin folder
// of that package.
function layout(
  name,
  {
    dependencies,
    optionalDependencies = [],
    packages,
    commands = {},
    files = {},
    packageCommands = {},
    appFiles = {},
  }
) {
  const root = join(temporary, name)
  const modules = join(root, "node_modules")
  const store = join(modules, ".pnpm")
  const nameOf = (key) => key.slice(0, key.indexOf("@", 1))
  const dir = (key) => join(store, key.replace("/", "+"), "node_modules", nameOf(key))
  const write = (path, content) => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
  for (const key of Object.keys(packages)) {
    write(join(dir(key), "package.json"), JSON.stringify({ name: nameOf(key) }))
    write(join(dir(key), "bin", "cli.js"), "")
    if (!existsSync(join(modules, nameOf(key)))) link(dir(key), join(modules, nameOf(key)))
  }
  for (const [key, contents] of Object.entries(files)) {
    for (const [path, content] of Object.entries(contents)) write(join(dir(key), path), content)
  }
  for (const [key, targets] of Object.entries(packageCommands)) {
    const bin = join(dir(key), "node_modules", ".bin")
    mkdirSync(bin, { recursive: true })
    for (const [command, target] of Object.entries(targets)) {
      shim(bin, command, relative(bin, join(dir(target), "bin", "cli.js")))
    }
  }
  const app = join(temporary, `${name}-app`)
  mkdirSync(app, { recursive: true })
  for (const [path, content] of Object.entries(appFiles)) write(join(app, path), content)
  for (const [key, deps] of Object.entries(packages)) {
    const entryModules = join(store, key.replace("/", "+"), "node_modules")
    for (const dep of deps) link(dir(dep), join(entryModules, nameOf(dep)))
  }
  const bin = join(modules, ".bin")
  mkdirSync(bin, { recursive: true })
  for (const [command, pkg] of Object.entries(commands)) {
    shim(bin, command, `../${pkg}/bin/cli.js`)
  }
  const versions = (names) => Object.fromEntries(names.map((d) => [d, "1"]))
  writeFileSync(
    join(root, "package.json"),
    JSON.stringify({
      name: "app",
      dependencies: versions(dependencies),
      optionalDependencies: versions(optionalDependencies),
    })
  )
  return { root, modules, store, app }
}

const storeEntries = (store) =>
  readdirSync(store)
    .filter((entry) => entry !== "node_modules")
    .sort()

const options = {
  buildOnly: ["vite", "@medusajs/ui"],
  allowedDependents: { bundler: "serve() does not load vite" },
  allowedUnresolvedImports: [],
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

test("removes only the version of a package that only a build-only subtree reaches", () => {
  const { root, modules, store } = layout("versions", {
    dependencies: ["server", "bundler"],
    packages: {
      "esbuild@1": [],
      "server@1": ["esbuild@1"],
      "bundler@1": ["vite@1"],
      "vite@1": ["esbuild@2"],
      "esbuild@2": [],
      "@medusajs/ui@1": [],
    },
  })

  const result = pruneRuntimeDependencies(root, options)

  assert.deepEqual(result.removed.sort(), ["@medusajs+ui@1", "esbuild@2", "vite@1"])
  assert.deepEqual(storeEntries(store), ["bundler@1", "esbuild@1", "server@1"])
  assert.ok(existsSync(join(modules, "esbuild", "package.json")))
  assert.ok(existsSync(join(store, "server@1", "node_modules", "esbuild", "package.json")))
})

test("reads the package name of a store entry with a peer suffix", () => {
  const { root, store } = layout("peers", {
    dependencies: ["server"],
    packages: {
      "server@1": ["react-dom@1_react@1"],
      "react-dom@1_react@1": ["react@1"],
      "react@1": [],
      "vite@1": [],
      "@medusajs/ui@1_react@1": ["react@1"],
    },
  })

  const result = pruneRuntimeDependencies(root, options)

  assert.deepEqual(result.removed.sort(), ["@medusajs+ui@1_react@1", "vite@1"])
  assert.deepEqual(storeEntries(store), ["react-dom@1_react@1", "react@1", "server@1"])
})

test("keeps the packages of a dependency cycle", () => {
  const { root, store } = layout("cycle", {
    dependencies: ["server"],
    packages: {
      "server@1": ["a@1"],
      "a@1": ["b@1"],
      "b@1": ["a@1"],
      "vite@1": ["a@1"],
      "@medusajs/ui@1": [],
    },
  })

  const result = pruneRuntimeDependencies(root, options)

  assert.equal(result.kept, 3)
  assert.deepEqual(storeEntries(store), ["a@1", "b@1", "server@1"])
})

test("ignores an optional dependency that is not installed", () => {
  const { root, store } = layout("optional", {
    dependencies: ["server"],
    optionalDependencies: ["fsevents"],
    packages: { "server@1": [], "vite@1": [], "@medusajs/ui@1": [] },
  })

  pruneRuntimeDependencies(root, options)

  assert.deepEqual(storeEntries(store), ["server@1"])
})

// server@1 has no declared dependency on esbuild. It can load esbuild only
// through the hoisted link, and esbuild is in the build-only subtree of vite.
const phantom = (name, files, appFiles = {}) =>
  layout(name, {
    dependencies: ["server", "bundler"],
    packages: {
      "server@1": ["shared@1"],
      "bundler@1": ["vite@1"],
      "vite@1": ["esbuild@1"],
      "esbuild@1": [],
      "shared@1": [],
      "@medusajs/ui@1": [],
    },
    files,
    appFiles,
  })

test("stops without changes when a kept file imports a deleted package", () => {
  const { root, store, app } = phantom("phantom", {
    "server@1": { "dist/export.js": 'const { build } = await import("esbuild")\n' },
  })
  const before = storeEntries(store)

  assert.throws(
    () => pruneRuntimeDependencies(root, { ...options, appDir: app }),
    /import packages that the script deletes: server\/dist\/export\.js -> esbuild\./
  )
  assert.deepEqual(storeEntries(store), before)
})

test("finds the import forms of a deleted package", () => {
  const { root, app } = phantom(
    "forms",
    {
      "server@1": {
        "a.js": 'module.exports = require ( "esbuild/lib/main" )',
        "b.mjs": "import { transform } from 'esbuild'",
        "c.cjs": 'require.resolve("vite/package.json")',
        "d.js": 'import "@medusajs/ui"',
      },
    },
    { "src/api/route.js": 'const { build } = require("vite")' }
  )

  const error = (() => {
    try {
      pruneRuntimeDependencies(root, { ...options, appDir: app })
    } catch (error) {
      return error.message
    }
  })()

  for (const hit of [
    "server/a.js -> esbuild",
    "server/b.mjs -> esbuild",
    "server/c.cjs -> vite",
    "server/d.js -> @medusajs/ui",
    "app/src/api/route.js -> vite",
  ]) {
    assert.ok(error?.includes(hit), `${hit} in ${error}`)
  }
})

test("accepts the imports that resolve after the deletion", () => {
  const { root, store, app } = phantom(
    "resolved",
    {
      "server@1": {
        "index.js": [
          'require("shared")',
          'require("server/package.json")',
          'require("./local.js")',
          'require("node:fs")',
          'require("fs/promises")',
          'require("pg-native")',
          "const name = `esbuild`",
          "// Run vite from the Admin build.",
          'const text = "from esbuild"',
        ].join("\n"),
        "index.d.ts": 'import { build } from "esbuild"',
      },
      // bundler declares vite and is in ALLOWED_DEPENDENTS.
      "bundler@1": { "dist/develop.js": 'await import("vite")' },
    },
    { "src/api/route.js": 'require("@medusajs/framework")' }
  )

  pruneRuntimeDependencies(root, { ...options, appDir: app })

  assert.deepEqual(storeEntries(store), ["bundler@1", "server@1", "shared@1"])
})

test("accepts a deleted import in a file of ALLOWED_UNRESOLVED_IMPORTS", () => {
  const { root, store, app } = phantom(
    "allowed",
    { "server@1": { "tests/build.test.js": 'require("esbuild")' } },
    { "src/admin/widget.js": 'import { Button } from "@medusajs/ui"' }
  )

  pruneRuntimeDependencies(root, {
    ...options,
    appDir: app,
    allowedUnresolvedImports: [
      { path: /^server\/tests\//, packages: ["esbuild"], reason: "tests" },
      { path: /^app\/src\/admin\//, packages: ["@medusajs/ui"], reason: "Admin extensions" },
    ],
  })

  assert.deepEqual(storeEntries(store), ["bundler@1", "server@1", "shared@1"])
})

test("removes the dangling commands in the node_modules/.bin folder of a kept package", () => {
  const { root, store } = layout("package-commands", {
    dependencies: ["bundler"],
    packages: {
      "bundler@1": ["vite@1", "shared@1"],
      "vite@1": [],
      "shared@1": [],
      "@medusajs/ui@1": [],
    },
    packageCommands: { "bundler@1": { vite: "vite@1", shared: "shared@1" } },
  })

  const result = pruneRuntimeDependencies(root, options)

  const bin = join(store, "bundler@1", "node_modules", "bundler", "node_modules", ".bin")
  assert.deepEqual(readdirSync(bin), ["shared"])
  assert.deepEqual(result.commands, ["bundler/node_modules/.bin/vite"])
})

test("stops when an allowed file imports a deleted package that its entry does not list", () => {
  const { root, app } = phantom("allowed-other", {
    "server@1": { "tests/build.test.js": 'require("vite")' },
  })

  assert.throws(
    () =>
      pruneRuntimeDependencies(root, {
        ...options,
        appDir: app,
        allowedUnresolvedImports: [{ path: /^server\/tests\//, packages: ["esbuild"], reason: "tests" }],
      }),
    /server\/tests\/build\.test\.js -> vite/
  )
})
