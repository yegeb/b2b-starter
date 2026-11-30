// Check that no test source in the apps assigns a fixed password. Tests must
// generate their passwords when they run, so that the repository contains no
// password. Run with: node --test tests/test-password-literals.test.mjs

import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))

// A password property or variable that gets a non-empty string literal, for
// example `password: "secret"`, or a fixed passphrase passed to a hash.
const passwordLiteral =
  /\b\w*password\w*\s*[:=]\s*(["'])[^"'\n]+\1|\bkdf\(\s*(["'])[^"'\n]*\2/i

const isTestSource = (path) =>
  path.startsWith("apps/") &&
  (/\.(spec|test)\.[cm]?[jt]sx?$/.test(path) ||
    path.includes("/integration-tests/") ||
    path.startsWith("apps/e2e/"))

/** Each line of a test source that assigns a fixed password. */
export function findPasswordLiterals(path, content) {
  return content
    .split("\n")
    .map((line, index) => ({ path, line: index + 1, text: line.trim() }))
    .filter(({ text }) => passwordLiteral.test(text))
}

test("the detector finds a fixed password and allows a generated one", () => {
  const source = [
    'const login = { email, password: "password" }',
    "const hash = await Scrypt.kdf('somepassword', config)",
    "const password = generateTestPassword()",
    "const wrong = { password: `${admin.password}-wrong` }",
    'url.password = ""',
  ].join("\n")

  assert.deepEqual(
    findPasswordLiterals("example.spec.ts", source).map(({ line }) => line),
    [1, 2]
  )
})

test("no tracked or new test source in the apps assigns a fixed password", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "--", "apps"],
    { cwd: root, encoding: "utf8" }
  )
    .split("\n")
    .filter((path) => path && isTestSource(path))
  assert.ok(files.length > 0, "no test sources found")

  const findings = files.flatMap((path) => {
    let content
    try {
      content = readFileSync(join(root, path), "utf8")
    } catch {
      return [] // Deleted in the working tree.
    }
    return findPasswordLiterals(path, content)
  })

  assert.deepEqual(
    findings.map(({ path, line }) => `${path}:${line}`),
    [],
    "Generate test passwords at run time instead of committing them."
  )
})
