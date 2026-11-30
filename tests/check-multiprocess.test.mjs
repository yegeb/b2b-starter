// Unit tests for the helpers of the multi-process check.
// They need no database or Redis. Run with: node --test tests/check-multiprocess.test.mjs

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  countKeyFamilies,
  describeEmulatorHost,
  describeRedisUrl,
  LineSplitter,
  logMessage,
  parseMarker,
  renderResults,
  sessionCookie,
  subscriberRuns,
} from "../scripts/lib/multiprocess-check.mjs"

test("the line splitter keeps a partial line until its newline arrives", () => {
  const lines = []
  const splitter = new LineSplitter((line) => lines.push(line))
  splitter.push(Buffer.from("one\ntw"))
  splitter.push(Buffer.from("o\r\nthree"))
  assert.deepEqual(lines, ["one", "two"])
  splitter.flush()
  assert.deepEqual(lines, ["one", "two", "three"])
})

test("a JSON log line yields its message and other lines stay as they are", () => {
  assert.equal(logMessage('{"level":"info","message":"hello"}'), "hello")
  assert.equal(logMessage("plain text"), "plain text")
  assert.equal(logMessage("{not json"), "{not json")
})

test("a subscriber marker parses from a production JSON line", () => {
  const line = JSON.stringify({
    level: "info",
    message:
      "MULTIPROCESS_CHECK subscriber event=customer.created id=cus_1 process=worker worker_mode=worker pid=42",
  })
  assert.deepEqual(parseMarker(line), {
    kind: "subscriber",
    fields: {
      event: "customer.created",
      id: "cus_1",
      process: "worker",
      worker_mode: "worker",
      pid: "42",
    },
  })
})

test("compact JSON and quoted values survive in a marker", () => {
  const marker = parseMarker(
    'MULTIPROCESS_CHECK lock-rejected key=k owner=o reason="Failed to acquire lock for key \\"k\\"" process=p pid=1'
  )
  assert.equal(marker.fields.reason, '"Failed to acquire lock for key \\"k\\""')
  const report = parseMarker('MULTIPROCESS_CHECK providers report={"a":{"b":"c"}} process=p pid=1')
  assert.deepEqual(JSON.parse(report.fields.report), { a: { b: "c" } })
})

test("a line without the marker is not a marker", () => {
  assert.equal(parseMarker('{"level":"info","message":"Server is ready"}'), null)
})

test("the session cookie is found among several Set-Cookie headers", () => {
  assert.equal(
    sessionCookie(["other=1; Path=/", "connect.sid=s%3Aabc.def; Path=/; Secure"]),
    "connect.sid=s%3Aabc.def"
  )
  assert.equal(sessionCookie([]), null)
  assert.equal(sessionCookie(undefined), null)
})

test("the Redis URL must carry a password", () => {
  assert.throws(() => describeRedisUrl(undefined), /MULTIPROCESS_CHECK_REDIS_URL/)
  assert.throws(() => describeRedisUrl("redis://localhost:6379"), /no password/)
  assert.throws(() => describeRedisUrl("http://:pw@localhost"), /redis:\/\//)
})

test("the Redis URL gives the database number and the decoded password", () => {
  const target = describeRedisUrl("redis://:p%40ss@localhost:6379/3")
  assert.equal(target.database, 3)
  assert.equal(target.password, "p@ss")
  assert.equal(target.rawPassword, "p%40ss")
  assert.equal(describeRedisUrl("redis://:pw@localhost:6379").database, 0)
})

test("the Pub/Sub emulator must be a loopback host and port", () => {
  assert.equal(describeEmulatorHost(" 127.0.0.1:8085 "), "127.0.0.1:8085")
  assert.equal(describeEmulatorHost("localhost:58085"), "localhost:58085")
  assert.equal(describeEmulatorHost("[::1]:8085"), "[::1]:8085")
  assert.throws(() => describeEmulatorHost(undefined), /MULTIPROCESS_CHECK_PUBSUB_EMULATOR_HOST/)
  assert.throws(() => describeEmulatorHost("pubsub.googleapis.com:443"), /loopback/)
  assert.throws(() => describeEmulatorHost("10.0.0.5:8085"), /loopback/)
  assert.throws(() => describeEmulatorHost("127.0.0.1"), /loopback/)
  assert.throws(() => describeEmulatorHost("127.0.0.1:70000"), /loopback/)
})

test("Redis keys are counted by family", () => {
  assert.deepEqual(
    countKeyFamilies(["sess:a", "sess:b", "bull:q:meta", "RedisEventBusService:events-queue:id"]),
    { RedisEventBusService: 1, bull: 1, sess: 2 }
  )
})

test("subscriber runs are grouped by customer in log order", () => {
  const markers = [
    { kind: "subscriber", fields: { id: "c1", process: "worker" } },
    { kind: "subscriber", fields: { id: "c2", process: "api-a" } },
    { kind: "subscriber", fields: { id: "c1", process: "worker" } },
    { kind: "lock-acquired", fields: { id: "ignored" } },
  ]
  assert.deepEqual(subscriberRuns(markers), { c1: ["worker", "worker"], c2: ["api-a"] })
})

test("the results table escapes pipes and states the verdict", () => {
  const text = renderResults([
    { phase: "p", name: "a", ok: true, detail: "x|y" },
    { phase: "p", name: "b", ok: false, detail: "broken" },
  ])
  assert.match(text, /x\\\|y/)
  assert.match(text, /\| FAIL \| broken \|/)
  assert.match(text, /1 of 2 checks failed\./)
  assert.match(renderResults([{ phase: "p", name: "a", ok: true }]), /All 1 checks passed\./)
})
