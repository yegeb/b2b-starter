// Remove the Admin build dependencies from a `pnpm deploy --prod` directory.
//
//   node apps/backend/scripts/prune-runtime-dependencies.mjs <deploy dir>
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
// dependencies in <deploy dir>/package.json. It does not enter the packages in
// BUILD_ONLY_PACKAGES. It then deletes each store entry that the walk did not
// reach, the links that point to a deleted entry and the command shims in
// node_modules/.bin whose target is deleted.
//
// The script stops with exit 1 and changes nothing when:
//   - a reached package other than the deploy root and ALLOWED_DEPENDENTS
//     depends on a build-only package, because that package can load it at
//     run time.
//   - a build-only package is not installed, so the list needs a review.

import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { join, resolve, sep } from "node:path"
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

const resolveLink = (path) => {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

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
  { buildOnly = BUILD_ONLY_PACKAGES, allowedDependents = ALLOWED_DEPENDENTS } = {}
) {
  const root = realpathSync(resolve(deployDir))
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
  // "$basedir/<relative path>". Remove the commands whose target is deleted.
  const bin = join(modules, ".bin")
  const commands = []
  if (existsSync(bin)) {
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
        commands.push(name)
      }
    }
  }

  return { removed, bytes, links, commands, kept: reached.size }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [deployDir] = process.argv.slice(2)
  if (!deployDir) {
    console.error("Usage: node prune-runtime-dependencies.mjs <deploy dir>")
    process.exit(2)
  }
  try {
    const result = pruneRuntimeDependencies(deployDir)
    console.log(
      `Removed ${result.removed.length} build-only store entries ` +
        `(${(result.bytes / 1e6).toFixed(1)} MB), ${result.links} links and ` +
        `${result.commands.length} commands (${result.commands.sort().join(", ")}). ` +
        `Kept ${result.kept} entries.`
    )
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}
