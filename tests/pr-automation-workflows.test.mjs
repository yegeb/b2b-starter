// Check that the pull request automation runs in this public repository.
// GitHub blocks pull_request_target in public repositories by default, and a
// blocked workflow ends in startup_failure before any job starts.
// Run with: node --test tests/pr-automation-workflows.test.mjs

import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const workflowsDir = fileURLToPath(new URL("../.github/workflows/", import.meta.url))
const workflowFiles = readdirSync(workflowsDir).filter((name) => /\.ya?ml$/.test(name))
// A checkout with core.autocrlf has CRLF line endings; the patterns expect LF.
const read = (name) => readFileSync(join(workflowsDir, name), "utf8").replaceAll("\r\n", "\n")

// The workflow text without comments, so that an explanation can name events.
const code = (text) => text.replace(/(^|\s)#.*$/gm, "$1")

// The value of the top-level `on:` key, up to the next top-level key.
function triggers(text) {
  const match = code(text).match(/^on:[^\n]*\n((?:[ \t]+[^\n]*\n|\n)*)/m)
  assert.ok(match, "the workflow has no top-level on: key")
  return match[0]
}

// The body of one job, up to the next job or the end of the file.
function job(text, name) {
  const match = code(text).match(
    new RegExp(`^  ${name}:\\n((?:    [^\\n]*\\n|[ \\t]*\\n)*)`, "m"),
  )
  assert.ok(match, `the workflow has no job ${name}`)
  return match[1]
}

const sameRepository = "github.event.pull_request.head.repo.full_name == github.repository"

test("no workflow uses the pull_request_target event", () => {
  assert.ok(workflowFiles.length > 0)
  for (const name of workflowFiles) {
    assert.doesNotMatch(code(read(name)), /\bpull_request_target\b/, name)
  }
})

const automation = [
  {
    file: "pr-tracking.yml",
    types: "[opened, edited, reopened, ready_for_review]",
    jobs: ["update-tracking"],
  },
  {
    file: "partner-review.yml",
    types: "[opened, ready_for_review]",
    jobs: ["assign-author", "request-review"],
  },
]

for (const { file, types, jobs } of automation) {
  test(`${file} runs on pull_request for the same activity types`, () => {
    const on = triggers(read(file))
    assert.match(on, /^  pull_request:\n/m)
    assert.ok(on.includes(`    types: ${types}\n`), on)
  })

  for (const name of jobs) {
    test(`${file} runs ${name} only for branches in this repository`, () => {
      const body = job(read(file), name)
      const condition = body.match(/^    if: (?:>\n((?:      [^\n]*\n)+)|([^\n]+)\n)/m)
      assert.ok(condition, `${name} has no if: condition`)
      const expression = (condition[1] ?? condition[2]).replace(/\s+/g, " ").trim()
      assert.ok(
        expression.startsWith(`${sameRepository} &&`) || expression === sameRepository,
        expression,
      )
    })
  }
}
