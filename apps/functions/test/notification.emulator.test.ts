import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
import type { CapturedMessage, DeliveryReceipt } from "../src/notification/capture.ts";
import { deriveSendKey } from "../src/notification/send-key.ts";
import { EmulatorProject, requireLoopbackEmulator } from "./emulator.ts";
import { attributesOf, validFixture } from "./fixtures.ts";

/**
 * Local run of the notification function (CMPE 48A task N2). The Pub/Sub
 * emulator pushes the N1 notification fixtures to `notification`, which the
 * Functions Framework serves from `src/index.ts` as a deployed function
 * does. The capture transport writes to the Cloud Storage emulator.
 *
 * | Variable                      | Use                                                    |
 * | ----------------------------- | ------------------------------------------------------ |
 * | `PUBSUB_EMULATOR_HOST`        | A loopback Pub/Sub emulator, for example `127.0.0.1:8085` |
 * | `CLOUD_STORAGE_EMULATOR_HOST` | A loopback fake-gcs-server, for example `127.0.0.1:4443` |
 * | `FUNCTION_TEST_LISTEN_HOST`   | Function listen address. Default `127.0.0.1`           |
 * | `FUNCTION_TEST_PUSH_HOST`     | Function host as the emulator container sees it. Default `host.docker.internal` |
 * | `FUNCTION_TEST_OUTPUT_DIR`    | Function log and run summary. Default a temporary folder |
 */

const MAX_READ_BYTES = 1024 * 1024;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const PREFIX = "n2-capture";
const TEST_DESTINATION = "delivered@notifications.test";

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
const functionScript = fileURLToPath(new URL("./notification-function.ts", import.meta.url));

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

/** A fixture with run-specific business IDs, derived as the worker derives them. */
const forRun = <E extends Notification>(name: string, run: string): E => {
  const base = structuredClone(validFixture(name).envelope) as Notification;
  if (base.kind === "approval.requested") {
    base.approval_id = `appr_n2${run}`;
    base.business_event_id = `approval-${base.approval_id}-requested`;
  } else {
    base.order_id = `order_n2${run}`;
    base.business_event_id = `order-${base.order_id}-placed`;
  }
  base.event_id = `${base.business_event_id}-to-${base.recipient.id}`;
  return base as E;
};

describe("notification function behind the Pub/Sub and Cloud Storage emulators", () => {
  const run = randomBytes(4).toString("hex");
  const project = new EmulatorProject(pubSubHost, `n2-fn-${run}`);
  const topic = `notifications-${run}`;
  const bucketName = `n2-notifications-${run}`;
  const storage = createCloudStorageClient(storageConfig);
  const bucket = new CloudStorageBucket(storage, bucketName);
  const summary: Record<string, unknown> = { run, pubsub: pubSubHost, storage: storageHost };
  let outputDir: string;
  let child: ChildProcess | undefined;
  let output = "";

  const logs = (): TriggerLogEntry[] =>
    output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as TriggerLogEntry)
      .filter((entry) => typeof entry.outcome === "string");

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

  const sendKeyOf = (envelope: Envelope) => {
    const notification = envelope as Notification;
    return deriveSendKey(notification.business_event_id, notification.recipient.id);
  };
  const messageKey = (envelope: Envelope) => `${PREFIX}/messages/${sendKeyOf(envelope)}.json`;
  const receiptKey = (envelope: Envelope) => `${PREFIX}/receipts/${sendKeyOf(envelope)}.json`;

  beforeAll(async () => {
    outputDir =
      process.env.FUNCTION_TEST_OUTPUT_DIR?.trim() || (await mkdtemp(join(tmpdir(), "n2-notification-")));
    await mkdir(outputDir, { recursive: true });
    const port = await freePort();
    // The bucket is created in the first test, so it starts with an outage.
    const started = spawn(process.execPath, [functionScript], {
      cwd: functionsDir,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        CLOUD_STORAGE_NOTIFICATIONS_BUCKET: bucketName,
        NOTIFICATION_CAPTURE_PREFIX: PREFIX,
        NOTIFICATION_DESTINATION_MODE: "test",
        NOTIFICATION_TEST_DESTINATION: TEST_DESTINATION,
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
    await writeFile(join(outputDir, `notification-function-${run}.log`), output);
    await writeFile(
      join(outputDir, `notification-summary-${run}.json`),
      `${JSON.stringify(summary, null, 2)}\n`
    );
  });

  it("retries while the capture bucket is unavailable and captures the message once it is", async () => {
    const order = forRun<OrderPlacedEnvelope>("order-placed", `outage${run}`);
    const id = await publish(order);
    await eventually(() =>
      expect(logs().filter((entry) => entry.message_id === id && entry.outcome === "retry").length).toBeGreaterThan(0)
    );
    await storage.createBucket(bucketName);
    expect(await outcomeOf(id)).toEqual(
      expect.objectContaining({ outcome: "processed", event_id: order.event_id })
    );
    expect((await json<CapturedMessage>(messageKey(order)))?.value.subject).toBe(
      `Order #${order.content.order_display_id} confirmed`
    );
    summary.outage = {
      retries: logs().filter((entry) => entry.message_id === id && entry.outcome === "retry").length,
    };
  });

  it("captures one message per recipient with the rendered subject, content and intended recipient", async () => {
    const admin1 = forRun<ApprovalRequestedEnvelope>("approval-requested", run);
    const admin2 = forRun<ApprovalRequestedEnvelope>("approval-requested-second-admin", run);
    const buyer = forRun<OrderPlacedEnvelope>("order-placed", run);
    expect(admin1.business_event_id).toBe(admin2.business_event_id);
    const ids = await Promise.all([admin1, admin2, buyer].map(publish));
    for (const [index, envelope] of [admin1, admin2, buyer].entries()) {
      expect(await outcomeOf(ids[index]!)).toEqual(
        expect.objectContaining({ outcome: "processed", event_id: envelope.event_id })
      );
    }

    const expected = [
      {
        envelope: admin1,
        subject: "Approval requested for a Fixture Company cart",
        text:
          "A cart of Fixture Company waits for your approval.\nItems: 2\nTotal: 118 EUR\n" +
          "Review the request in the approvals page of your account.",
        recipient: { id: "cus_n1fixture01", role: "company_admin", email: "approver-1@example.test" },
      },
      {
        envelope: admin2,
        subject: "Approval requested for a Fixture Company cart",
        text:
          "A cart of Fixture Company waits for your approval.\nItems: 2\nTotal: 118 EUR\n" +
          "Review the request in the approvals page of your account.",
        recipient: { id: "cus_n1fixture02", role: "company_admin", email: "approver-2@example.test" },
      },
      {
        envelope: buyer,
        subject: "Order #1001 confirmed",
        text:
          "We received your order #1001.\nItems: 2\nTotal: 118 EUR\n" +
          "You can follow the order in the orders page of your account.",
        recipient: { id: "cus_n1fixture03", role: "buyer", email: "buyer@example.test" },
      },
    ];
    const captured: Record<string, unknown>[] = [];
    for (const { envelope, subject, text, recipient } of expected) {
      const message = await json<CapturedMessage>(messageKey(envelope));
      expect(message?.value).toEqual(
        expect.objectContaining({
          delivery_key: sendKeyOf(envelope),
          event_id: envelope.event_id,
          business_event_id: envelope.business_event_id,
          destination_mode: "test",
          to: TEST_DESTINATION,
          intended_recipient: recipient,
          subject,
          text,
        })
      );
      const receipt = await json<DeliveryReceipt>(receiptKey(envelope));
      expect(receipt?.value).toEqual(
        expect.objectContaining({
          state: "accepted",
          event_id: envelope.event_id,
          recipient: { id: recipient.id, role: recipient.role },
          transport: "capture",
          transport_message_id: `${messageKey(envelope)}#${message!.generation}`,
        })
      );
      expect(JSON.stringify(receipt!.value)).not.toMatch(/@|Fixture Company|Total/);
      captured.push({ key: messageKey(envelope), to: message!.value.to, intended: recipient.id, subject });
    }
    summary.captured = captured;

    // The worker can publish one event twice, and an operator can replay it.
    const generations = await Promise.all(
      [messageKey(buyer), receiptKey(buyer)].map(async (key) => (await json(key))!.generation)
    );
    for (const id of [await publish(buyer), await publish(buyer)]) {
      expect((await outcomeOf(id)).outcome).toBe("processed");
    }
    expect(
      await Promise.all(
        [messageKey(buyer), receiptKey(buyer)].map(async (key) => (await json(key))!.generation)
      )
    ).toEqual(generations);
    const [files] = await storage
      .bucket(bucketName)
      .getFiles({ prefix: `${PREFIX}/messages/${sendKeyOf(buyer)}` });
    expect(files.map((file) => file.name)).toEqual([messageKey(buyer)]);
  });

  it("rejects invalid content on its first delivery and processes the valid message after it", async () => {
    const invalid = forRun<OrderPlacedEnvelope>("order-placed", `inv${run}`);
    invalid.content = { ...invalid.content, total: "1e3" };
    const valid = forRun<OrderPlacedEnvelope>("order-placed", `next${run}`);
    const [malformedId, invalidId, validId] = await project.publish(topic, [
      { data: Buffer.from("{", "utf8"), attributes: attributesOf(valid) },
      { data: Buffer.from(JSON.stringify(invalid), "utf8"), attributes: attributesOf(invalid) },
      { data: Buffer.from(JSON.stringify(valid), "utf8"), attributes: attributesOf(valid) },
    ]);
    expect(await outcomeOf(malformedId!)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "MALFORMED_JSON", terminal: true })
    );
    expect(await outcomeOf(invalidId!)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "INVALID_CONTENT",
        reason: "INVALID_CONTENT: missing or invalid content fields: total",
      })
    );
    expect((await outcomeOf(validId!)).outcome).toBe("processed");
    expect(await json(messageKey(invalid))).toBeUndefined();
    const rejection = await json<Record<string, string>>(
      `${PREFIX}/rejections/notification/${invalidId}.json`
    );
    expect(rejection?.value).toEqual(
      expect.objectContaining({ event_id: invalid.event_id, code: "INVALID_CONTENT" })
    );
    // A terminal answer acknowledges the message: no redelivery follows.
    await sleep(3_000);
    for (const id of [malformedId!, invalidId!, validId!]) {
      expect(logs().filter((entry) => entry.message_id === id)).toHaveLength(1);
    }
  });

  /** The ACL entries of `key` that grant access to every caller. */
  const publicGrants = async (key: string) => {
    const [entries] = await storage.bucket(bucketName).file(key).acl.get();
    return (Array.isArray(entries) ? entries : [entries])
      .map((entry) => `${entry.entity} ${entry.role}`)
      .filter((grant) => /^all(Authenticated)?Users /.test(grant));
  };

  it("writes the messages, receipts and rejection records without public access", async () => {
    // A control object: the emulator records a public-read ACL, so the check below can fail.
    const control = `controls/public-${run}.txt`;
    await storage.bucket(bucketName).file(control).save("control", {
      resumable: false,
      predefinedAcl: "publicRead",
    });
    expect(await publicGrants(control)).toEqual(["allUsers READER"]);
    await storage.bucket(bucketName).file(control).delete();

    const [files] = await storage.bucket(bucketName).getFiles({ prefix: `${PREFIX}/` });
    const keys = files.map((file) => file.name);
    expect(keys).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^n2-capture\/messages\//),
        expect.stringMatching(/^n2-capture\/receipts\//),
        expect.stringMatching(/^n2-capture\/rejections\/notification\//),
      ])
    );
    for (const key of keys) {
      expect({ key, grants: await publicGrants(key) }).toEqual({ key, grants: [] });
    }
    summary.private_objects = keys.length;
  });

  it("keeps addresses, subjects and message text out of the function log", () => {
    expect(output).not.toMatch(/@example\.test|@notifications\.test|Fixture Company|Total:/);
  });
});
