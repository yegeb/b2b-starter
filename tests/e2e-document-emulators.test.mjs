// Check that a CI browser test run cannot skip the quote document tests
// (issue #174). It needs only Node.js.
// Run with: node --test tests/e2e-document-emulators.test.mjs

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { documentEmulators } from "../apps/e2e/scripts/documents.mjs"

const runner = new URL("../apps/e2e/scripts/run-e2e.mjs", import.meta.url)
const turbo = JSON.parse(
  readFileSync(new URL("../turbo.json", import.meta.url), "utf8")
)

const pubsub = "127.0.0.1:8085"
const storage = "127.0.0.1:4443"

const runRunner = (env) =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runner.pathname], {
      env: {
        PATH: process.env.PATH,
        // The runner must stop before it uses the database.
        E2E_DATABASE_URL: "postgres://unused@127.0.0.1:1/unused",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    })
    let output = ""
    child.stdout.on("data", (chunk) => (output += chunk))
    child.stderr.on("data", (chunk) => (output += chunk))
    child.on("error", reject)
    child.on("exit", (code) => resolve({ code, output }))
  })

test("turbo passes both emulator hosts through to the browser tests", () => {
  const passThrough = turbo.tasks["test:e2e"].passThroughEnv
  assert.ok(passThrough.includes("CI"))
  assert.ok(passThrough.includes("PUBSUB_EMULATOR_HOST"))
  assert.ok(passThrough.includes("CLOUD_STORAGE_EMULATOR_HOST"))
})

test("a run with both hosts has the document pipeline, with or without CI", () => {
  const expected = { pubsub, storage }
  assert.deepEqual(
    documentEmulators({
      PUBSUB_EMULATOR_HOST: pubsub,
      CLOUD_STORAGE_EMULATOR_HOST: storage,
    }),
    expected
  )
  assert.deepEqual(
    documentEmulators({
      CI: "true",
      PUBSUB_EMULATOR_HOST: `http://${pubsub}`,
      CLOUD_STORAGE_EMULATOR_HOST: ` ${storage} `,
    }),
    expected
  )
})

test("a local run without the hosts skips the document pipeline", () => {
  assert.equal(documentEmulators({}), undefined)
  assert.equal(documentEmulators({ CI: "false" }), undefined)
  assert.equal(documentEmulators({ CI: "0" }), undefined)
})

test("a local run with one host fails", () => {
  assert.throws(
    () => documentEmulators({ PUBSUB_EMULATOR_HOST: pubsub }),
    /Set both PUBSUB_EMULATOR_HOST and CLOUD_STORAGE_EMULATOR_HOST/
  )
})

test("a CI run fails and names each missing host", () => {
  for (const CI of ["true", "1"]) {
    assert.throws(
      () => documentEmulators({ CI }),
      /CI is set.*Set PUBSUB_EMULATOR_HOST and CLOUD_STORAGE_EMULATOR_HOST/
    )
  }
  assert.throws(
    () => documentEmulators({ CI: "true", PUBSUB_EMULATOR_HOST: pubsub }),
    /CI is set.*Set CLOUD_STORAGE_EMULATOR_HOST to/
  )
  assert.throws(
    () =>
      documentEmulators({ CI: "true", CLOUD_STORAGE_EMULATOR_HOST: storage }),
    /CI is set.*Set PUBSUB_EMULATOR_HOST to/
  )
})

test("a CI run refuses a host that is not a loopback address", () => {
  assert.throws(
    () =>
      documentEmulators({
        CI: "true",
        PUBSUB_EMULATOR_HOST: "pubsub.example.test:8085",
        CLOUD_STORAGE_EMULATOR_HOST: storage,
      }),
    /PUBSUB_EMULATOR_HOST must name a loopback emulator/
  )
})

test("the browser test runner stops with exit code 2 in CI without the hosts", async () => {
  const { code, output } = await runRunner({ CI: "true" })
  assert.equal(code, 2)
  assert.match(
    output,
    /CI is set, so the browser tests must run the quote document tests/
  )
  assert.doesNotMatch(output, /Migrating/)
})
