// Remove the Admin build dependencies from a `pnpm deploy --prod` directory.
//
//   node apps/backend/scripts/prune-runtime-dependencies.mjs <deploy dir> [<app dir>]
//
// `medusa build` bundles the Admin into .medusa/server/public/admin. At run
// time, `medusa start` serves those files with `serve()` of
// @medusajs/admin-bundler, which loads only express, compression and
// @medusajs/admin-shared. `medusa db:migrate` and `medusa exec` do not load the
// Admin. The production dependencies still hold the Admin build tools (Vite,
// the @medusajs/dashboard sources, Tailwind CSS and, through them, esbuild,
// rollup and TypeScript) and the libraries of the Admin extensions, because
// the Medusa packages declare them as dependencies.
//
// The script walks the pnpm virtual store (node_modules/.pnpm) from the
// dependencies in <deploy dir>/package.json. It follows the links in the
// node_modules folder of each store entry, so it sees only the declared and
// peer dependencies. It does not enter the packages in BUILD_ONLY_PACKAGES.
// It then deletes each store entry that the walk did not reach, the links
// that point to a deleted entry and the command shims whose target is
// deleted: in node_modules/.bin and in the node_modules/.bin folder of each
// kept package.
//
// The root .npmrc sets shamefully-hoist=true, so a package can also load an
// undeclared ("phantom") dependency through the hoisted links. The walk does
// not see these imports. Before it deletes anything, the script therefore
// reads the JavaScript files of the kept packages and of <app dir> (the
// .medusa/server build output). It finds each bare package name in a
// require(), require.resolve(), import() or import ... from statement and
// resolves it from that file as Node does, without the entries to delete.
// A name that resolves now and does not resolve after the deletion is an
// unresolved import. Declared imports of ALLOWED_DEPENDENTS and the files in
// ALLOWED_UNRESOLVED_IMPORTS are exceptions. This is a static check: it does
// not see a package name that the code builds at run time.
//
// The script stops with exit 1 and changes nothing when:
//   - a reached package other than the deploy root and ALLOWED_DEPENDENTS
//     declares a build-only package as a dependency, because that package can
//     load it at run time.
//   - a build-only package is not installed, so the list needs a review.
//   - a kept file has an unresolved import that is not an exception.
//
// node_modules/.modules.yaml still names the deleted packages after the
// script runs. Only pnpm reads that file, and the image does not contain pnpm.

import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { builtinModules } from "node:module"
import { basename, dirname, join, relative, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"

// Packages that only `medusa build` and the Admin development server load.
export const BUILD_ONLY_PACKAGES = [
  // @medusajs/admin-bundler imports these only in build() and develop().
  "@medusajs/admin-vite-plugin",
  "@medusajs/dashboard",
  "@vitejs/plugin-react",
  "autoprefixer",
  "postcss",
  "tailwindcss",
  "vite",
  // The Admin extensions import these. `medusa build` bundles them into the
  // Admin files.
  "@hookform/resolvers",
  "@medusajs/admin-sdk",
  "@medusajs/icons",
  "@medusajs/js-sdk",
  "@medusajs/ui",
  "@tanstack/react-query",
  "react-hook-form",
  "react-i18next",
  "react-router-dom",
]

// Packages that the runtime loads and that also depend on build-only
// packages, with the reason that the runtime does not load those.
export const ALLOWED_DEPENDENTS = {
  "@medusajs/admin-bundler":
    "serve() loads only express, compression and @medusajs/admin-shared",
  "@medusajs/cloud":
    "its Admin extensions are bundled by medusa build; the server code imports no build-only package",
  "@medusajs/draft-order":
    "its Admin extensions are bundled by medusa build; the server code imports no build-only package",
  "@medusajs/types": "it declares vite for its type definitions only",
}

// Kept files that import a deleted package, with the reason that the API, the
// worker, `medusa db:migrate` and `medusa exec` do not load that package
// through them. `path` matches "<package name>/<path in the package>" or, for
// the files in <app dir>, "app/<path in app dir>". `packages` lists the
// deleted packages that the files can import.
export const ALLOWED_UNRESOLVED_IMPORTS = [
  {
    path: /^app\/public\/admin\//,
    packages: ["motion", "react-router"],
    reason: "the built Admin files run in the browser. medusa start only sends them",
  },
  {
    path: /^[^/]+(?:\/[^/]+)?\/\.medusa\/server\/src\/admin\//,
    packages: ["react-i18next"],
    reason: "the Admin extensions of a Medusa plugin. medusa build bundles them",
  },
  {
    path: /^@medusajs\/admin-bundler\/dist\/index\.js$/,
    packages: ["@medusajs/ui"],
    reason: "createTailwindConfig() resolves it in a try block. Only build() and develop() call it",
  },
  {
    path: /^@medusajs\/cli\/cli\.js$/,
    packages: ["typescript"],
    reason:
      "it resolves typescript in the try block that loads ts-node. ts-node is not installed, " +
      "and with NODE_ENV=production the block ignores the error",
  },
  {
    path: /^@medusajs\/framework\/dist\/build-tools\//,
    packages: ["typescript"],
    reason: "the commands build, plugin:build and plugin:develop load the build tools",
  },
  {
    path: /^@ardatan\/relay-compiler\/lib\/language\/javascript\/RelayFlow/,
    packages: ["@babel/types"],
    reason:
      "the Flow type generator. @graphql-tools/relay-operation-optimizer loads only " +
      "the core and transforms files",
  },
]

const listPackages = (dir) => {
  if (!existsSync(dir)) return []
  const names = []
  for (const name of readdirSync(dir)) {
    if (name.startsWith(".")) continue
    if (name.startsWith("@")) {
      for (const scoped of readdirSync(join(dir, name))) names.push(`${name}/${scoped}`)
    } else {
      names.push(name)
    }
  }
  return names
}

const isLink = (path) => lstatSync(path).isSymbolicLink()

const exists = (path) => {
  try {
    lstatSync(path)
    return true
  } catch {
    return false
  }
}

const resolveLink = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

const SCANNED_FILE = /\.[cm]?js$/
// A quoted string after require(, require.resolve(, import(, import or from.
const SPECIFIER =
  /\b(?:require(?:\.resolve)?\s*\(\s*|import\s*\(\s*|import\s+|from\s*)(["'])([^"'\s]+)\1/g
const PACKAGE_NAME = /^(?:@[a-z0-9~][\w.~-]*\/)?[a-z0-9~][\w.~-]*$/i
const BUILTINS = new Set(builtinModules)

// The package name of a bare specifier, or null for a relative path, an
// absolute path, a URL, a Node built-in module or a string that is not a
// package name.
const packageNameOf = (specifier) => {
  if (/^[./]/.test(specifier) || specifier.includes(":")) return null
  const parts = specifier.split("/")
  const name = specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]
  if (BUILTINS.has(name) || !PACKAGE_NAME.test(name)) return null
  return name
}

// The JavaScript files under dir. It does not enter node_modules folders or
// follow links.
function* sourceFiles(dir) {
  for (const child of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, child.name)
    if (child.isDirectory()) {
      if (child.name !== "node_modules") yield* sourceFiles(path)
    } else if (child.isFile() && SCANNED_FILE.test(child.name)) {
      yield path
    }
  }
}

const toPosix = (path) => path.split(sep).join("/")

const sizeOf = (path) => {
  const stat = lstatSync(path)
  if (stat.isSymbolicLink()) return 0
  if (!stat.isDirectory()) return stat.size
  let total = 0
  for (const child of readdirSync(path)) total += sizeOf(join(path, child))
  return total
}

export function pruneRuntimeDependencies(
  deployDir,
  {
    appDir,
    buildOnly = BUILD_ONLY_PACKAGES,
    allowedDependents = ALLOWED_DEPENDENTS,
    allowedUnresolvedImports = ALLOWED_UNRESOLVED_IMPORTS,
  } = {}
) {
  const root = realpathSync(resolve(deployDir))
  const app = appDir === undefined ? null : realpathSync(resolve(appDir))
  const modules = join(root, "node_modules")
  const store = join(modules, ".pnpm")
  if (!existsSync(store)) {
    throw new Error(`${store} does not exist. Run pnpm deploy first.`)
  }
  const buildOnlySet = new Set(buildOnly)

  // Map each package directory in the store to its entry and package name.
  const packages = new Map()
  const entries = readdirSync(store).filter(
    (entry) => entry !== "node_modules" && entry !== "lock.yaml"
  )
  for (const entry of entries) {
    const entryModules = join(store, entry, "node_modules")
    for (const name of listPackages(entryModules)) {
      const path = join(entryModules, name)
      if (!isLink(path)) packages.set(realpathSync(path), { entry, name })
    }
  }
  const dependenciesOf = (entry) => {
    const entryModules = join(store, entry, "node_modules")
    return listPackages(entryModules)
      .map((name) => join(entryModules, name))
      .filter(isLink)
      .map(resolveLink)
      .filter((path) => path && packages.has(path))
  }

  const installed = new Set([...packages.values()].map(({ name }) => name))
  const missing = buildOnly.filter((name) => !installed.has(name))
  if (missing.length) {
    throw new Error(
      `These build-only packages are not installed: ${missing.join(", ")}. ` +
        "Review BUILD_ONLY_PACKAGES."
    )
  }

  const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
  const queue = []
  for (const [names, optional] of [
    [Object.keys(manifest.dependencies ?? {}), false],
    [Object.keys(manifest.optionalDependencies ?? {}), true],
  ]) {
    for (const name of names) {
      if (buildOnlySet.has(name)) continue
      const path = resolveLink(join(modules, name))
      if (path && packages.has(path)) queue.push(path)
      else if (!optional) throw new Error(`The dependency ${name} is not installed.`)
    }
  }

  const reached = new Set()
  const violations = []
  while (queue.length) {
    const { entry, name } = packages.get(queue.pop())
    if (reached.has(entry)) continue
    reached.add(entry)
    for (const dependency of dependenciesOf(entry)) {
      const target = packages.get(dependency)
      if (!buildOnlySet.has(target.name)) {
        queue.push(dependency)
      } else if (!(name in allowedDependents)) {
        violations.push(`${name} -> ${target.name}`)
      }
    }
  }
  if (violations.length) {
    throw new Error(
      "These runtime packages depend on build-only packages and can load them: " +
        `${[...new Set(violations)].sort().join(", ")}. ` +
        "Keep the package or add the dependent to ALLOWED_DEPENDENTS with a reason."
    )
  }

  const removed = entries.filter((entry) => !reached.has(entry))
  const removedSet = new Set(removed)
  const isDeleted = (path) =>
    path.startsWith(store + sep) && removedSet.has(path.slice(store.length + 1).split(sep)[0])

  // Resolve a package name from a list of node_modules folders, in Node's
  // order. Give "kept" when the first match that stays is found, "deleted"
  // when only deleted entries match and "missing" when nothing matches.
  const resolveAfterDeletion = (folders, name) => {
    let result = "missing"
    for (const folder of folders) {
      const target = resolveLink(join(folder, name))
      if (!target) continue
      if (!isDeleted(target)) return "kept"
      result = "deleted"
    }
    return result
  }
  // Node looks in the node_modules folder of each parent folder of a file.
  // Look up to the deploy root, the root of the image's node_modules. The
  // files of <app dir> are in the image root, next to node_modules.
  const foldersOf = (dir) => {
    const folders = []
    for (let parent = dir; ; parent = dirname(parent)) {
      if (basename(parent) !== "node_modules") folders.push(join(parent, "node_modules"))
      if (parent === root || parent === dirname(parent)) return folders
    }
  }
  const scanned = []
  for (const [path, { entry, name }] of packages) {
    if (reached.has(entry)) scanned.push({ dir: path, label: name, entry })
  }
  if (app) scanned.push({ dir: app, label: "app", entry: null })
  const unresolved = new Set()
  const cache = new Map()
  let files = 0
  for (const { dir, label, entry } of scanned) {
    for (const file of sourceFiles(dir)) {
      files++
      const shown = `${label}/${toPosix(relative(dir, file))}`
      const folder = dirname(file)
      for (const match of readFileSync(file, "utf8").matchAll(SPECIFIER)) {
        const name = packageNameOf(match[2])
        if (!name || name === label) continue
        const key = `${entry === null ? "app" : folder}\0${name}`
        if (!cache.has(key)) {
          const folders = entry === null ? [modules] : foldersOf(folder)
          cache.set(key, resolveAfterDeletion(folders, name))
        }
        if (cache.get(key) !== "deleted") continue
        // A declared dependency on a deleted package passed the walk above,
        // so its package is in ALLOWED_DEPENDENTS.
        if (entry !== null && exists(join(store, entry, "node_modules", name))) continue
        if (
          allowedUnresolvedImports.some(
            ({ path, packages }) => path.test(shown) && packages.includes(name)
          )
        ) {
          continue
        }
        unresolved.add(`${shown} -> ${name}`)
      }
    }
  }
  if (unresolved.size) {
    throw new Error(
      "These kept files import packages that the script deletes: " +
        `${[...unresolved].sort().join(", ")}. ` +
        "Keep the package or add the file to ALLOWED_UNRESOLVED_IMPORTS with a reason."
    )
  }

  let bytes = 0
  for (const entry of removed) {
    bytes += sizeOf(join(store, entry))
    rmSync(join(store, entry), { recursive: true, force: true })
  }

  // Remove the links that now point to a deleted entry.
  let links = 0
  const linkDirs = [modules, join(store, "node_modules")]
  for (const entry of reached) linkDirs.push(join(store, entry, "node_modules"))
  for (const dir of linkDirs) {
    for (const name of listPackages(dir)) {
      const path = join(dir, name)
      if (isLink(path) && !resolveLink(path)) {
        rmSync(path)
        links++
      }
    }
  }

  // pnpm writes each command in node_modules/.bin as a shell script that runs
  // "$basedir/<relative path>". Remove the commands whose target is deleted,
  // in node_modules/.bin and in the node_modules/.bin folder of each kept
  // package.
  const bins = [{ bin: join(modules, ".bin"), prefix: "" }]
  for (const { dir, label, entry } of scanned) {
    if (entry !== null) {
      bins.push({ bin: join(dir, "node_modules", ".bin"), prefix: `${label}/node_modules/.bin/` })
    }
  }
  const commands = []
  for (const { bin, prefix } of bins) {
    if (!existsSync(bin)) continue
    for (const name of readdirSync(bin)) {
      const path = join(bin, name)
      let targets
      if (isLink(path)) {
        targets = [readlinkSync(path)]
      } else {
        const script = readFileSync(path, "utf8")
        targets = [...script.matchAll(/"\$basedir\/([^"]+)"/g)]
          .map((match) => match[1])
          .filter((target) => target !== "node")
      }
      if (targets.some((target) => !existsSync(resolve(bin, target.split("/").join(sep))))) {
        rmSync(path)
        commands.push(`${prefix}${name}`)
      }
    }
  }

  return { removed, bytes, links, commands, kept: reached.size, files }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [deployDir, appDir] = process.argv.slice(2)
  if (!deployDir) {
    console.error("Usage: node prune-runtime-dependencies.mjs <deploy dir> [<app dir>]")
    process.exit(2)
  }
  try {
    const result = pruneRuntimeDependencies(deployDir, { appDir })
    console.log(
      `Removed ${result.removed.length} build-only store entries ` +
        `(${(result.bytes / 1e6).toFixed(1)} MB), ${result.links} links and ` +
        `${result.commands.length} commands (${result.commands.sort().join(", ")}). ` +
        `Kept ${result.kept} entries. Checked the imports in ${result.files} files.`
    )
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
