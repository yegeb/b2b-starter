// Check that the deployment procedure names only what exists at this commit:
// relative links and their anchors, repository paths in code spans, and the
// B2B_* variables of the operator scripts.
// Run with: node --test tests/deployment-docs.test.mjs

import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, normalize } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("..", import.meta.url))
const documents = [
  "README.md",
  "infra/README.md",
  "infra/terraform/functions/README.md",
  "infra/terraform/session/locust.md",
  "loadtest/README.md",
]

const read = (path) => readFileSync(join(repoRoot, path), "utf8")

// The text outside fenced code blocks, where Markdown makes links.
function prose(markdown) {
  return markdown.replace(/^```[\s\S]*?^```/gm, "")
}

// GitHub heading anchors: lowercase, punctuation removed, each space a
// hyphen, and -1, -2 and so on for repeated headings.
function anchors(markdown) {
  const seen = new Map()
  const result = new Set()
  for (const [, heading] of prose(markdown).matchAll(/^#{1,6} (.+)$/gm)) {
    const text = heading.replace(/`/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    const slug = text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, "")
      .replace(/ /g, "-")
    const count = seen.get(slug) ?? 0
    seen.set(slug, count + 1)
    result.add(count ? `${slug}-${count}` : slug)
  }
  return result
}

test("the relative links of the deployment documents resolve", () => {
  const problems = []
  for (const document of documents) {
    const text = prose(read(document))
    for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/.test(target)) continue
      const [path, anchor] = target.split("#")
      const resolved = path ? normalize(join(dirname(document), path)) : document
      if (!existsSync(join(repoRoot, resolved))) {
        problems.push(`${document}: ${target} does not exist`)
        continue
      }
      if (anchor && resolved.endsWith(".md") && !anchors(read(resolved)).has(anchor)) {
        problems.push(`${document}: ${target} names no heading of ${resolved}`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

test("the repository paths in code spans exist", () => {
  const problems = []
  for (const document of documents) {
    for (const [, path] of read(document).matchAll(
      /`((?:infra|scripts|loadtest|apps)\/[A-Za-z0-9_./-]+)`/g
    )) {
      // Generated files of the local installation are not in the repository.
      if (/\/\.env(\.local)?$/.test(path)) continue
      if (!existsSync(join(repoRoot, dirname(document), path)) && !existsSync(join(repoRoot, path))) {
        problems.push(`${document}: ${path} does not exist`)
      }
    }
  }
  assert.deepEqual(problems, [])
})

function filesUnder(path) {
  const full = join(repoRoot, path)
  if (statSync(full).isFile()) return [path]
  return readdirSync(full).flatMap((name) => filesUnder(join(path, name)))
}

test("each B2B_* variable of the procedure is read by a script or a manifest", () => {
  const scripts = [...filesUnder("infra/scripts"), ...filesUnder("infra/kubernetes")]
    .filter((path) => /\.(sh|py|yaml)$/.test(path) && !/\/test-/.test(path))
    .map(read)
    .join("\n")
  const problems = []
  for (const document of ["README.md", "infra/README.md", "infra/terraform/session/locust.md"]) {
    for (const [name] of read(document).matchAll(/\bB2B_[A-Z0-9_]+/g)) {
      if (!new RegExp(`\\b${name}\\b`).test(scripts)) {
        problems.push(`${document}: no script or manifest reads ${name}`)
      }
    }
  }
  assert.deepEqual([...new Set(problems)], [])
})

test("the procedure links the optional Terraform resources it can create", () => {
  // A document beside a Terraform root describes an opt-in part of it, such
  // as the P5 Locust VM. The procedure must link the document itself.
  const readme = read("README.md")
  const missing = filesUnder("infra/terraform")
    .filter((path) => path.endsWith(".md"))
    .filter((path) => !readme.includes(`](${path})`) && !readme.includes(`](${path}#`))
  assert.deepEqual(missing, [])
})
