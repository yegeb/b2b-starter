import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Envelope } from "../src/shared/contract.ts";
import type { RejectionRecord } from "../src/shared/stores.ts";
import type { TriggerLogEntry } from "../src/shared/trigger.ts";
import { EmulatorProject, requireLoopbackEmulator } from "./emulator.ts";
import {
  attributesOf,
  contract,
  dataOf,
  messages,
  paddedQuoteEnvelope,
  validFixture,
} from "./fixtures.ts";

/**
 * Local trigger run (CMPE 48A task E4): the Pub/Sub emulator pushes the
 * version 1 fixtures to the probe function, which the Functions Framework
 * serves with the shared trigger. Emulator redelivery after a non-2xx answer
 * stands in for the retry of a second-generation function trigger.
 *
 * | Variable                     | Use                                                       |
 * | ---------------------------- | --------------------------------------------------------- |
 * | `PUBSUB_EMULATOR_HOST`       | A loopback emulator, for example `127.0.0.1:8085`         |
 * | `FUNCTION_TEST_LISTEN_HOST`  | Probe listen address. Default `127.0.0.1`                 |
 * | `FUNCTION_TEST_PUSH_HOST`    | Probe host as the emulator container sees it. Default `host.docker.internal` |
 * | `FUNCTION_TEST_OUTPUT_DIR`   | Probe logs and the run summary. Default a temporary folder |
 */

const emulatorHost = requireLoopbackEmulator();
const listenHost = process.env.FUNCTION_TEST_LISTEN_HOST?.trim() || "127.0.0.1";
const pushHost = process.env.FUNCTION_TEST_PUSH_HOST?.trim() || "host.docker.internal";
const functionsDir = fileURLToPath(new URL("..", import.meta.url));
const probeScript = fileURLToPath(new URL("./probe-function.ts", import.meta.url));

/** The age bound of the probes. A short bound keeps the run short. */
const MAX_EVENT_AGE_MS = 12_000;
/** Eventarc Standard event size limit, 512 KB, as decimal kilobytes. */
const EVENTARC_MAX_EVENT_BYTES = 512_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const eventually = async <T>(check: () => Promise<T> | T, timeoutMs = 30_000) => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await sleep(100);
    }
  }
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, listenHost, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const readJsonLines = async <T>(file: string): Promise<T[]> => {
  try {
    return (await readFile(file, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
};

/** One probe function process, which the test can stop and start again. */
class Probe {
  readonly topic: string;
  readonly port: number;
  readonly stateDir: string;
  readonly plan: Record<string, unknown>;
  output = "";
  starts = 0;
  child: ChildProcess | undefined;
  exit: Promise<{ code: number | null; signal: NodeJS.Signals | null }> | undefined;

  constructor(topic: string, port: number, stateDir: string, plan: Record<string, unknown>) {
    this.topic = topic;
    this.port = port;
    this.stateDir = stateDir;
    this.plan = plan;
  }

  async start() {
    this.starts += 1;
    const child = spawn(process.execPath, [probeScript], {
      cwd: functionsDir,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        E4_PROBE_TOPIC: this.topic,
        E4_PROBE_HOST: listenHost,
        E4_PROBE_PORT: String(this.port),
        E4_PROBE_STATE_DIR: this.stateDir,
        E4_PROBE_MAX_EVENT_AGE_MS: String(MAX_EVENT_AGE_MS),
        E4_PROBE_PLAN: JSON.stringify(this.plan),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    child.stdout?.on("data", (chunk) => (this.output += chunk));
    child.stderr?.on("data", (chunk) => (this.output += chunk));
    this.exit = new Promise((resolve) =>
      child.on("exit", (code, signal) => resolve({ code, signal }))
    );
    const ready = this.starts;
    await eventually(() => {
      if (child.exitCode !== null || child.signalCode !== null) {
        throw new Error(`The probe stopped before it was ready:\n${this.output}`);
      }
      expect(this.tagged("E4_PROBE_READY")).toHaveLength(ready);
    }, 20_000).catch((error) => {
      // A probe that stopped is a failure, not a reason to wait.
      throw error;
    });
  }

  async stop() {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill("SIGTERM");
      await this.exit;
    }
  }

  private lines() {
    return this.output.split("\n").filter(Boolean);
  }

  tagged<T = Record<string, unknown>>(tag: string): T[] {
    return this.lines()
      .filter((line) => line.startsWith(`${tag} `))
      .map((line) => JSON.parse(line.slice(tag.length + 1)) as T);
  }

  /** The trigger log entries: one for each delivery. */
  logs(): TriggerLogEntry[] {
    return this.lines()
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as TriggerLogEntry)
      .filter((entry) => typeof entry.outcome === "string");
  }

  deliveriesOf(messageId: string) {
    return this.logs().filter((entry) => entry.message_id === messageId);
  }

  effects() {
    return readJsonLines<{ event_id: string; message_id: string; pid: number }>(
      join(this.stateDir, "effects.jsonl")
    );
  }

  async effectsOf(eventId: string) {
    return (await this.effects()).filter((entry) => entry.event_id === eventId);
  }

  rejections() {
    return readJsonLines<RejectionRecord>(join(this.stateDir, "rejections.jsonl"));
  }
}

const orderEnvelope = (name: string): Envelope => ({
  version: 1,
  event_id: `order-order_e4${name}-placed`,
  kind: "order.placed",
  order_id: `order_e4${name}`,
  cart_id: `cart_e4${name}`,
  occurred_at: "2026-11-30T09:10:00.000Z",
});

const messageOf = (envelope: Envelope) => ({
  data: Buffer.from(JSON.stringify(envelope), "utf8"),
  attributes: attributesOf(envelope),
});

const retried = orderEnvelope("retry");
const alwaysFails = orderEnvelope("always");
const permanent = orderEnvelope("perm");
const crashes = orderEnvelope("crash");
const deadLettered = orderEnvelope("deadletter");

const plan = {
  [retried.event_id]: { transient_failures: 2 },
  [alwaysFails.event_id]: { always_fail: true },
  [permanent.event_id]: { permanent: true },
  [crashes.event_id]: { crash_after_complete: true },
  [deadLettered.event_id]: { always_fail: true },
};

describe("shared trigger behind an emulator push subscription", () => {
  const run = randomBytes(4).toString("hex");
  const project = new EmulatorProject(emulatorHost, `e4-fn-${run}`);
  const topics = {
    notifications: `notifications-${run}`,
    quotes: `quote-documents-${run}`,
    deadLetterSource: `notifications-dl-source-${run}`,
    deadLetter: `notifications-dead-letter-${run}`,
  };
  const summary: Record<string, unknown> = {
    run,
    emulator: emulatorHost,
    max_event_age_ms: MAX_EVENT_AGE_MS,
  };
  let outputDir: string;
  let notifications: Probe;
  let quotes: Probe;

  const endpoint = (probe: Probe, topic: string) =>
    `http://${pushHost}:${probe.port}/${project.topicPath(topic)}`;

  beforeAll(async () => {
    outputDir =
      process.env.FUNCTION_TEST_OUTPUT_DIR?.trim() ||
      (await mkdtemp(join(tmpdir(), "e4-trigger-")));
    await mkdir(outputDir, { recursive: true });
    const stateRoot = join(outputDir, `state-${run}`);
    notifications = new Probe(
      "notifications",
      await freePort(),
      join(stateRoot, "notifications"),
      plan
    );
    quotes = new Probe("quote-documents", await freePort(), join(stateRoot, "quotes"), plan);
    await notifications.start();
    await quotes.start();

    for (const topic of Object.values(topics)) {
      await project.createTopic(topic);
    }
    const retryPolicy = { minimumBackoff: "1s", maximumBackoff: "2s" };
    await project.createPushSubscription(
      `${topics.notifications}-push`,
      topics.notifications,
      endpoint(notifications, topics.notifications),
      { retryPolicy }
    );
    await project.createPushSubscription(
      `${topics.quotes}-push`,
      topics.quotes,
      endpoint(quotes, topics.quotes),
      { retryPolicy }
    );
    await project.createPushSubscription(
      `${topics.deadLetterSource}-push`,
      topics.deadLetterSource,
      endpoint(notifications, topics.deadLetterSource),
      {
        retryPolicy: { minimumBackoff: "1s", maximumBackoff: "1s" },
        deadLetterPolicy: {
          deadLetterTopic: project.topicPath(topics.deadLetter),
          maxDeliveryAttempts: 5,
        },
      }
    );
    await project.createPullSubscription(`${topics.deadLetter}-pull`, topics.deadLetter);
  });

  afterAll(async () => {
    await notifications?.stop();
    await quotes?.stop();
    if (!outputDir) return;
    await writeFile(join(outputDir, `probe-notifications-${run}.log`), notifications?.output ?? "");
    await writeFile(join(outputDir, `probe-quote-documents-${run}.log`), quotes?.output ?? "");
    await writeFile(
      join(outputDir, `trigger-emulator-summary-${run}.json`),
      `${JSON.stringify(summary, null, 2)}\n`
    );
  });

  it("processes the valid messages once and records each malformed or invalid message as terminal on its first delivery", async () => {
    const approval = validFixture("approval-requested");
    const order = validFixture("order-placed");
    const rejected = messages.rejected.filter((fixture) => fixture.topic === "notifications");
    expect(rejected.length).toBe(messages.rejected.length);
    // Valid messages go out around the invalid ones.
    const batch = [
      { name: approval.name, data: dataOf(approval), attributes: approval.attributes },
      ...rejected.slice(0, 5).map((fixture) => ({
        name: fixture.name,
        data: dataOf(fixture),
        attributes: fixture.attributes,
      })),
      { name: order.name, data: dataOf(order), attributes: order.attributes },
      ...rejected.slice(5).map((fixture) => ({
        name: fixture.name,
        data: dataOf(fixture),
        attributes: fixture.attributes,
      })),
    ];
    const ids = await project.publish(topics.notifications, batch);
    const idOf = Object.fromEntries(batch.map((entry, index) => [entry.name, ids[index]!]));

    await eventually(async () => {
      expect(await notifications.effectsOf(approval.envelope.event_id)).toHaveLength(1);
      expect(await notifications.effectsOf(order.envelope.event_id)).toHaveLength(1);
      expect(await notifications.rejections()).toHaveLength(rejected.length);
    });
    const records = await notifications.rejections();
    for (const fixture of rejected) {
      const record = records.find((entry) => entry.message_id === idOf[fixture.name]);
      expect({ fixture: fixture.name, code: record?.code }).toEqual({
        fixture: fixture.name,
        code: fixture.code,
      });
      expect(record?.reason.startsWith(`${fixture.code}: `)).toBe(true);
    }

    // A nack would come back within about one second. None does.
    await sleep(3_000);
    const deliveries: Record<string, number> = {};
    for (const entry of batch) {
      deliveries[entry.name] = notifications.deliveriesOf(idOf[entry.name]!).length;
    }
    expect(Object.values(deliveries).every((count) => count === 1)).toBe(true);
    expect(notifications.deliveriesOf(idOf[approval.name]!)[0]?.outcome).toBe("processed");
    expect(notifications.deliveriesOf(idOf[order.name]!)[0]?.outcome).toBe("processed");
    for (const fixture of rejected) {
      expect(notifications.deliveriesOf(idOf[fixture.name]!)[0]).toEqual(
        expect.objectContaining({ outcome: "rejected", severity: "ERROR", terminal: true })
      );
    }
    for (const secret of rejected.flatMap((fixture) => fixture.must_not_log ?? [])) {
      expect(notifications.output).not.toContain(secret);
    }
    summary.mixed_batch = {
      deliveries,
      rejections: records.map(({ code, reason, event_id, message_id }) => ({
        code,
        reason,
        event_id,
        message_id,
      })),
    };
  });

  it("accepts the largest quote document request, rejects the first larger one and keeps the push body under the Eventarc limit", async () => {
    const valid = validFixture("quote-document-requested").envelope;
    const withRevision = (envelope: Envelope, revision: number) =>
      ({
        ...envelope,
        revision,
        event_id: `quote-quo_e4fixture01-sent-r${revision}`,
      }) as Envelope;
    const largest = withRevision(
      paddedQuoteEnvelope(contract.oversize.largest_accepted_bytes),
      2
    );
    const tooLarge = withRevision(
      paddedQuoteEnvelope(contract.oversize.first_rejected_bytes),
      3
    );
    expect(Buffer.byteLength(JSON.stringify(largest), "utf8")).toBe(131_072);
    expect(Buffer.byteLength(JSON.stringify(tooLarge), "utf8")).toBe(131_073);
    const [, largestId, tooLargeId] = await project.publish(topics.quotes, [
      messageOf(valid),
      messageOf(largest),
      messageOf(tooLarge),
    ]);

    await eventually(async () => {
      expect(await quotes.effectsOf(valid.event_id)).toHaveLength(1);
      expect(await quotes.effectsOf(largest.event_id)).toHaveLength(1);
      expect(await quotes.rejections()).toEqual([
        expect.objectContaining({
          event_id: tooLarge.event_id,
          message_id: tooLargeId,
          code: "MESSAGE_TOO_LARGE",
          reason: "MESSAGE_TOO_LARGE: the message data is 131073 bytes. The limit is 131072 bytes.",
        }),
      ]);
      // The probe writes the effect before the trigger logs the delivery,
      // so the log line can reach the test a little later.
      expect(quotes.deliveriesOf(largestId!)[0]).toEqual(
        expect.objectContaining({ outcome: "processed", bytes: 131_072 })
      );
    });
    const pushBytes = quotes.tagged<{ bytes: number }>("E4_REQUEST").map((entry) => entry.bytes);
    const largestPush = Math.max(...pushBytes);
    expect(largestPush).toBeGreaterThan(4 * Math.ceil(131_072 / 3));
    expect(largestPush).toBeLessThan(EVENTARC_MAX_EVENT_BYTES);
    summary.size_boundary = {
      largest_accepted_data_bytes: 131_072,
      first_rejected_data_bytes: 131_073,
      largest_push_body_bytes: largestPush,
      eventarc_limit_bytes: EVENTARC_MAX_EVENT_BYTES,
    };
  });

  it("acknowledges a republished event ID as a duplicate without a second effect", async () => {
    const approval = validFixture("approval-requested").envelope;
    const [id] = await project.publish(topics.notifications, [messageOf(approval)]);
    await eventually(() =>
      expect(notifications.deliveriesOf(id!)).toEqual([
        expect.objectContaining({ outcome: "duplicate", event_id: approval.event_id }),
      ])
    );
    expect(await notifications.effectsOf(approval.event_id)).toHaveLength(1);
    summary.duplicate = { message_id: id, outcome: "duplicate", effects: 1 };
  });

  it("processes a message once after two transient handler failures", async () => {
    const [id] = await project.publish(topics.notifications, [messageOf(retried)]);
    await eventually(async () => {
      expect(await notifications.effectsOf(retried.event_id)).toHaveLength(1);
      // The trigger logs the delivery after the effect, so wait for the line.
      expect(notifications.deliveriesOf(id!).at(-1)?.outcome).toBe("processed");
    });
    const outcomes = notifications.deliveriesOf(id!);
    expect(outcomes.map((entry) => entry.outcome)).toEqual(["retry", "retry", "processed"]);
    expect(outcomes[0]).toEqual(
      expect.objectContaining({
        severity: "WARNING",
        terminal: false,
        reason: "PROVIDER_TIMEOUT: provider timeout for <email>",
      })
    );
    summary.transient_recovery = { outcomes: outcomes.map((entry) => entry.outcome) };
  });

  it("ends the retries of a message whose handler always fails with an EXPIRED record", async () => {
    const publishedAt = Date.now();
    const [id] = await project.publish(topics.notifications, [messageOf(alwaysFails)]);
    const record = await eventually(async () => {
      const found = (await notifications.rejections()).find(
        (entry) => entry.message_id === id
      );
      expect(found).toEqual(
        expect.objectContaining({ event_id: alwaysFails.event_id, code: "EXPIRED" })
      );
      // The trigger logs the terminal line only after the record is stored.
      expect(notifications.deliveriesOf(id!).at(-1)?.outcome).toBe("rejected");
      return found!;
    }, 60_000);
    const terminalAt = Date.now();
    const count = notifications.deliveriesOf(id!).length;
    // The terminal answer acknowledged the message, so no delivery follows.
    await sleep(4_000);
    const outcomes = notifications.deliveriesOf(id!);
    expect(outcomes).toHaveLength(count);
    expect(outcomes.at(-1)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "EXPIRED", terminal: true })
    );
    expect(outcomes.slice(0, -1).every((entry) => entry.outcome === "retry")).toBe(true);
    expect(outcomes.length).toBeGreaterThanOrEqual(3);
    expect(await notifications.effectsOf(alwaysFails.event_id)).toEqual([]);
    expect(record.reason).toMatch(/^EXPIRED: the message is \d+ ms old\. The bound is 12000 ms\.$/);
    summary.bounded_failure = {
      deliveries: outcomes.length,
      seconds_to_terminal: Math.round((terminalAt - publishedAt) / 100) / 10,
      reason: record.reason,
    };
  });

  it("records a permanent handler error on the first delivery", async () => {
    const [id] = await project.publish(topics.notifications, [messageOf(permanent)]);
    await eventually(async () =>
      expect((await notifications.rejections()).find((entry) => entry.message_id === id)).toEqual(
        expect.objectContaining({
          event_id: permanent.event_id,
          code: "RECIPIENT_REJECTED",
          reason: "RECIPIENT_REJECTED: the provider rejected <email>",
        })
      )
    );
    await sleep(3_000);
    expect(notifications.deliveriesOf(id!)).toHaveLength(1);
    expect(await notifications.effectsOf(permanent.event_id)).toEqual([]);
  });

  it("keeps one effect when the function stops after the receipt and before the acknowledgement", async () => {
    const [id] = await project.publish(topics.notifications, [messageOf(crashes)]);
    const stopped = await notifications.exit!;
    expect(stopped.signal).toBe("SIGKILL");
    expect(notifications.tagged("E4_PROBE_CRASH")).toEqual([
      expect.objectContaining({ event_id: crashes.event_id }),
    ]);
    expect(await notifications.effectsOf(crashes.event_id)).toHaveLength(1);

    // The restarted instance gets the redelivery and finds the receipt.
    await notifications.start();
    await eventually(() =>
      expect(notifications.deliveriesOf(id!).map((entry) => entry.outcome)).toEqual([
        "processed",
        "duplicate",
      ])
    );
    expect(await notifications.effectsOf(crashes.event_id)).toHaveLength(1);
    summary.stop_before_ack = { outcomes: ["processed", "stopped", "duplicate"], effects: 1 };
  });

  it("moves a message that keeps failing to the dead-letter topic after the maximum delivery attempts", async () => {
    const [id] = await project.publish(topics.deadLetterSource, [messageOf(deadLettered)]);
    const forwarded = await eventually(async () => {
      const pulled = await project.pull(`${topics.deadLetter}-pull`);
      expect(pulled).toHaveLength(1);
      return pulled[0]!;
    }, 60_000);
    // Pub/Sub adds the source subscription and the delivery count.
    expect(forwarded.message.attributes).toEqual(
      expect.objectContaining({
        ...attributesOf(deadLettered),
        CloudPubSubDeadLetterSourceDeliveryCount: "5",
      })
    );
    expect(Buffer.from(forwarded.message.data ?? "", "base64").toString("utf8")).toBe(
      JSON.stringify(deadLettered)
    );
    const count = notifications.deliveriesOf(id!).length;
    await sleep(3_000);
    expect(notifications.deliveriesOf(id!)).toHaveLength(count);
    expect(notifications.deliveriesOf(id!).every((entry) => entry.outcome === "retry")).toBe(true);
    expect(await notifications.effectsOf(deadLettered.event_id)).toEqual([]);
    summary.dead_letter = {
      max_delivery_attempts: 5,
      deliveries: count,
      forwarded_event_id: forwarded.message.attributes?.event_id,
      forwarded_delivery_count:
        forwarded.message.attributes?.CloudPubSubDeadLetterSourceDeliveryCount,
    };
  });

  it("leaves no event ID with more than one effect", async () => {
    const effects = [...(await notifications.effects()), ...(await quotes.effects())];
    const counts = new Map<string, number>();
    for (const effect of effects) {
      counts.set(effect.event_id, (counts.get(effect.event_id) ?? 0) + 1);
    }
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
    expect(notifications.output).not.toContain("buyer@example.com");
    summary.effects = Object.fromEntries(counts);
  });
});
