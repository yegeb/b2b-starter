// The clean checkout check of scripts/build-release-images.mjs.
//
// The script runs in a temporary Git repository that holds only the script
// and a release record. The storefront target without its public values
// stops before any Docker command, so the test needs no Docker engine. The
// message tells which check stopped the script.

import { execFileSync, spawnSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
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
