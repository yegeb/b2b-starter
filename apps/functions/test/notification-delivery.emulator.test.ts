import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BOUNCE_TEST_DESTINATION,
  CaptureTransport,
  DeliveryReceiptStore,
  type CapturedMessage,
  type DeliveryReceipt,
} from "../src/notification/capture.ts";
import { intentReceipt } from "../src/notification/delivery.ts";
import { notificationEmail } from "../src/notification/handler.ts";
import { deriveSendKey } from "../src/notification/send-key.ts";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  createCloudStorageClient,
  readCurrentObject,
} from "../src/shared/cloud-storage.ts";
import type {
  ApprovalRequestedEnvelope,
  Envelope,
  OrderPlacedEnvelope,
} from "../src/shared/contract.ts";
import type { TriggerLogEntry } from "../src/shared/trigger.ts";
import { Fault, type FaultRule } from "./email-adapters.ts";
import { EmulatorProject, requireLoopbackEmulator } from "./emulator.ts";
import { attributesOf, validFixture } from "./fixtures.ts";

/**
 * Idempotent sends and delivery receipts of the notification function
 * behind the Pub/Sub and Cloud Storage emulators (CMPE 48A task N3).
 *
 * The Pub/Sub emulator pushes run-specific N1 fixtures to the notification
 * function, which the Functions Framework serves with its transport wrapped
 * in a fault injector (`notification-faults-function.ts`). The capture
 * transport writes to fake-gcs-server. The function runs in recipient mode,
 * so a recipient at the bounce test address gets the refusal of the capture
 * transport itself.
 *
 * The variables are those of `notification.emulator.test.ts`.
 */

const MAX_READ_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const PREFIX = "n3-capture";
const HOUR = 60 * 60 * 1000;

const pubSubHost = requireLoopbackEmulator();
const storageConfig = buildCloudStorageClientConfig();
const storageHost = storageConfig.emulatorHost;
if (!storageHost || !LOOPBACK_HOSTS.includes(new URL(`http://${storageHost}`).hostname)) {
  throw new Error(
    "The notification emulator tests need CLOUD_STORAGE_EMULATOR_HOST to point at a local Cloud Storage emulator"
  );
}
const listenHost = process.env.FUNCTION_TEST_LISTEN_HOST?.trim() || "127.0.0.1";
const pushHost = process.env.FUNCTION_TEST_PUSH_HOST?.trim() || "host.docker.internal";
const functionsDir = fileURLToPath(new URL("..", import.meta.url));
const functionScript = fileURLToPath(new URL("./notification-faults-function.ts", import.meta.url));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const eventually = async <T>(check: () => Promise<T> | T, timeoutMs = 30_000): Promise<T> => {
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

type Notification = ApprovalRequestedEnvelope | OrderPlacedEnvelope;

/** An order fixture with a run-specific business ID, derived as the worker derives it. */
const orderFor = (name: string): OrderPlacedEnvelope => {
  const base = structuredClone(validFixture("order-placed").envelope) as OrderPlacedEnvelope;
  base.order_id = `order_n3${name}`;
  base.business_event_id = `order-${base.order_id}-placed`;
  base.event_id = `${base.business_event_id}-to-${base.recipient.id}`;
  return base;
};

const sendKeyOf = (envelope: Notification) =>
  deriveSendKey(envelope.business_event_id, envelope.recipient.id);

type AdapterCallLine = { adapter_call: "send" | "lookup"; key: string; event_id: string; fault?: string };

describe("notification send keys and receipts behind the Pub/Sub and Cloud Storage emulators", () => {
  const run = randomBytes(4).toString("hex");
  const project = new EmulatorProject(pubSubHost, `n3-fn-${run}`);
  const topic = `notifications-${run}`;
  const bucketName = `n3-notifications-${run}`;
  const storage = createCloudStorageClient(storageConfig);
  const bucket = new CloudStorageBucket(storage, bucketName);
  const capture = new CaptureTransport(bucket, PREFIX);
  const receipts = new DeliveryReceiptStore(bucket, PREFIX);
  const destination = { mode: "recipient" } as const;
  const summary: Record<string, unknown> = { run, pubsub: pubSubHost, storage: storageHost };

  const timeout = orderFor(`timeout${run}`);
  const olderAccepted = orderFor(`older${run}`);
  const olderLost = orderFor(`lost${run}`);
  const bounced = orderFor(`bounce${run}`);
  bounced.recipient.email = BOUNCE_TEST_DESTINATION;
  const faults: FaultRule[] = [
    { event_id: timeout.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
  ];

  let outputDir: string;
  let child: ChildProcess | undefined;
  let output = "";

  const lines = () =>
    output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  const logs = (): TriggerLogEntry[] =>
    lines().filter((entry) => typeof entry.outcome === "string") as unknown as TriggerLogEntry[];
  const callsOf = (envelope: Notification) =>
    (lines().filter((entry) => typeof entry.adapter_call === "string") as unknown as AdapterCallLine[])
      .filter((call) => call.event_id === envelope.event_id)
      .map((call) => (call.fault ? `${call.adapter_call}:${call.fault}` : call.adapter_call));

  /** The final outcome of a message, once the function logged one. */
  const outcomeOf = (messageId: string) =>
    eventually(() => {
      const found = logs().filter(
        (entry) => entry.message_id === messageId && entry.outcome !== "retry"
      );
      expect(found).toHaveLength(1);
      return found[0]!;
    });

  const publish = async (envelope: Envelope) => {
    const [id] = await project.publish(topic, [
      { data: Buffer.from(JSON.stringify(envelope), "utf8"), attributes: attributesOf(envelope) },
    ]);
    return id!;
  };

  const json = async <T>(key: string): Promise<{ value: T; generation: string } | undefined> => {
    const stored = await readCurrentObject(bucket, key, MAX_READ_BYTES);
    return stored
      ? { value: JSON.parse(stored.data.toString("utf8")) as T, generation: stored.object.generation }
      : undefined;
  };

  const messageKey = (envelope: Notification) => capture.messageKey(sendKeyOf(envelope));
  const receiptKey = (envelope: Notification) => receipts.receiptKey(sendKeyOf(envelope));
  const receiptOf = async (envelope: Notification) =>
    (await json<DeliveryReceipt>(receiptKey(envelope)))?.value;
  const messagesOf = async (envelope: Notification) => {
    const [files] = await storage
      .bucket(bucketName)
      .getFiles({ prefix: `${PREFIX}/messages/${sendKeyOf(envelope)}` });
    return files.map((file) => file.name);
  };

  beforeAll(async () => {
    outputDir =
      process.env.FUNCTION_TEST_OUTPUT_DIR?.trim() || (await mkdtemp(join(tmpdir(), "n3-notification-")));
    await mkdir(outputDir, { recursive: true });
    await storage.createBucket(bucketName);
    const port = await freePort();
    const started = spawn(process.execPath, [functionScript], {
      cwd: functionsDir,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        CLOUD_STORAGE_NOTIFICATIONS_BUCKET: bucketName,
        NOTIFICATION_CAPTURE_PREFIX: PREFIX,
        NOTIFICATION_DESTINATION_MODE: destination.mode,
        NOTIFICATION_TEST_FAULTS: JSON.stringify(faults),
        NOTIFICATION_FUNCTION_HOST: listenHost,
        NOTIFICATION_FUNCTION_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = started;
    started.stdout?.on("data", (chunk) => (output += chunk));
    started.stderr?.on("data", (chunk) => (output += chunk));
    await eventually(() => {
      if (started.exitCode !== null || started.signalCode !== null) {
        throw new Error(`The function stopped before it was ready:\n${output}`);
      }
      expect(output).toContain("NOTIFICATION_FUNCTION_READY");
    }, 20_000);
    await project.createTopic(topic);
    await project.createPushSubscription(
      `${topic}-push`,
      topic,
      `http://${pushHost}:${port}/${project.topicPath(topic)}`,
      { retryPolicy: { minimumBackoff: "1s", maximumBackoff: "2s" } }
    );
  });

  afterAll(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child!.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
    if (!outputDir) return;
    await writeFile(join(outputDir, `notification-delivery-function-${run}.log`), output);
    await writeFile(
      join(outputDir, `notification-delivery-summary-${run}.json`),
      `${JSON.stringify(summary, null, 2)}\n`
    );
  });

  it("retries a timeout after acceptance with the same send key and keeps one message and one receipt", async () => {
    const id = await publish(timeout);
    expect(await outcomeOf(id)).toEqual(
      expect.objectContaining({ outcome: "processed", event_id: timeout.event_id })
    );
    const retries = logs().filter((entry) => entry.message_id === id && entry.outcome === "retry");
    expect(retries).toHaveLength(1);
    expect(retries[0]!.reason).toMatch(/^TRANSPORT_TIMEOUT: /);
    expect(callsOf(timeout)).toEqual([`send:${Fault.TIMEOUT_AFTER_ACCEPTANCE}`, "send"]);

    expect(await messagesOf(timeout)).toEqual([messageKey(timeout)]);
    const message = (await json<CapturedMessage>(messageKey(timeout)))!;
    expect(message.value).toEqual(
      expect.objectContaining({
        delivery_key: sendKeyOf(timeout),
        event_id: timeout.event_id,
        to: timeout.recipient.email,
        subject: `Order #${timeout.content.order_display_id} confirmed`,
      })
    );
    const receipt = await receiptOf(timeout);
    expect(receipt).toEqual(
      expect.objectContaining({
        version: 2,
        state: "accepted",
        delivery_key: sendKeyOf(timeout),
        event_id: timeout.event_id,
        attempts: 2,
        transport: "capture",
        transport_message_id: `${messageKey(timeout)}#${message.generation}`,
      })
    );
    expect(receipt!.timeline.map((entry) => entry.event)).toEqual(["attempt", "attempt", "accepted"]);
    summary.timeout_after_acceptance = {
      send_key: sendKeyOf(timeout),
      retries: retries.length,
      calls: callsOf(timeout),
      messages: 1,
      receipt: { state: receipt!.state, attempts: receipt!.attempts },
    };
  });

  it("sends nothing for a redelivered or replayed event with an accepted receipt", async () => {
    const generations = await Promise.all(
      [messageKey(timeout), receiptKey(timeout)].map(async (key) => (await json(key))!.generation)
    );
    for (const id of [await publish(timeout), await publish(timeout)]) {
      expect((await outcomeOf(id)).outcome).toBe("processed");
    }
    expect(callsOf(timeout)).toEqual([`send:${Fault.TIMEOUT_AFTER_ACCEPTANCE}`, "send"]);
    expect(
      await Promise.all(
        [messageKey(timeout), receiptKey(timeout)].map(async (key) => (await json(key))!.generation)
      )
    ).toEqual(generations);
    expect(await messagesOf(timeout)).toEqual([messageKey(timeout)]);
  });

  it("reconciles an ambiguous send older than the key window before it would retry", async () => {
    // An attempt 25 hours ago stored its intent, and the transport accepted
    // its message, but the attempt recorded no outcome.
    const earlier = Date.now() - 25 * HOUR;
    const accepted = notificationEmail(olderAccepted, destination);
    expect(await receipts.create(intentReceipt(accepted, "capture", earlier))).toBeDefined();
    const sent = await capture.send(accepted);
    // An attempt 25 hours ago stored its intent and lost the send before the transport got it.
    const lost = notificationEmail(olderLost, destination);
    expect(await receipts.create(intentReceipt(lost, "capture", earlier))).toBeDefined();

    const ids = [await publish(olderAccepted), await publish(olderLost)];
    for (const id of ids) {
      expect((await outcomeOf(id)).outcome).toBe("processed");
    }

    expect(callsOf(olderAccepted)).toEqual(["lookup"]);
    expect(await messagesOf(olderAccepted)).toEqual([messageKey(olderAccepted)]);
    const acceptedReceipt = await receiptOf(olderAccepted);
    expect(acceptedReceipt).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 1,
        transport_message_id: sent.transportMessageId,
        window_started_at: new Date(earlier).toISOString(),
      })
    );
    expect(acceptedReceipt!.timeline.map((entry) => entry.event)).toEqual([
      "attempt",
      "reconciled",
      "accepted",
    ]);
    expect(acceptedReceipt!.timeline[1]).toEqual(
      expect.objectContaining({ event: "reconciled", result: "accepted" })
    );

    expect(callsOf(olderLost)).toEqual(["lookup", "send"]);
    expect(await messagesOf(olderLost)).toEqual([messageKey(olderLost)]);
    const lostReceipt = await receiptOf(olderLost);
    expect(lostReceipt).toEqual(expect.objectContaining({ state: "accepted", attempts: 2 }));
    expect(Date.parse(lostReceipt!.window_started_at)).toBeGreaterThan(earlier + 24 * HOUR);
    expect(lostReceipt!.timeline.map((entry) => entry.event)).toEqual([
      "attempt",
      "reconciled",
      "attempt",
      "accepted",
    ]);
    expect(lostReceipt!.timeline[1]).toEqual(
      expect.objectContaining({ event: "reconciled", result: "not_found" })
    );
    summary.reconciliation = {
      accepted_earlier: { calls: callsOf(olderAccepted), messages: 1 },
      not_accepted_earlier: { calls: callsOf(olderLost), messages: 1 },
    };
  });

  it("records a permanent failure as a distinct terminal outcome without a retry", async () => {
    const id = await publish(bounced);
    expect(await outcomeOf(id)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "RECIPIENT_REJECTED",
        terminal: true,
        event_id: bounced.event_id,
      })
    );
    const receipt = await receiptOf(bounced);
    expect(receipt).toEqual(
      expect.objectContaining({
        state: "failed",
        attempts: 1,
        failure: { code: "RECIPIENT_REJECTED", detail: expect.any(String) },
      })
    );
    expect(receipt).not.toHaveProperty("transport_message_id");
    expect(await messagesOf(bounced)).toEqual([]);
    const rejection = await json<Record<string, string>>(
      `${PREFIX}/rejections/notification/${id}.json`
    );
    expect(rejection?.value).toEqual(
      expect.objectContaining({ event_id: bounced.event_id, code: "RECIPIENT_REJECTED" })
    );
    // A terminal answer acknowledges the message: no redelivery follows.
    await sleep(3_000);
    expect(logs().filter((entry) => entry.message_id === id)).toHaveLength(1);

    // A replay gets the same outcome from the receipt and sends nothing.
    const replay = await publish(bounced);
    expect(await outcomeOf(replay)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "RECIPIENT_REJECTED" })
    );
    expect(callsOf(bounced)).toEqual(["send"]);
    summary.permanent_failure = { code: "RECIPIENT_REJECTED", calls: callsOf(bounced), messages: 0 };
  });

  it("keeps each object private and the receipts and the log free of addresses and message text", async () => {
    const [files] = await storage.bucket(bucketName).getFiles({ prefix: `${PREFIX}/` });
    const keys = files.map((file) => file.name);
    for (const key of keys) {
      const [entries] = await storage.bucket(bucketName).file(key).acl.get();
      const grants = (Array.isArray(entries) ? entries : [entries])
        .map((entry) => `${entry.entity} ${entry.role}`)
        .filter((grant) => /^all(Authenticated)?Users /.test(grant));
      expect({ key, grants }).toEqual({ key, grants: [] });
    }
    const receiptKeys = keys.filter((key) => key.startsWith(`${PREFIX}/receipts/`));
    expect(receiptKeys).toHaveLength(4);
    for (const key of receiptKeys) {
      const text = JSON.stringify((await json(key))!.value);
      expect(text).not.toMatch(/@|confirmed|Total|Items/);
    }
    expect(output).not.toMatch(/@example\.test|@notifications\.test|confirmed|Total:/);
    summary.private_objects = keys.length;
  });
});
