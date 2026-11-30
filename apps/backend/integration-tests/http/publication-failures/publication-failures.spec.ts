import { spawn } from "node:child_process";
import { join } from "node:path";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  approvalRequestedIntent,
  orderPlacedIntent,
} from "../../../src/workflows/publication/__tests__/notification-fixtures";
import {
  PUBLICATION_MESSAGE_MAX_BYTES,
  PUBLICATION_MODULE,
  PublicationModuleService,
  PublicationPublisher,
  PublicationPublisherOptions,
  PubSubTransport,
  retryDelayCeilingMs,
  type PublicationTransport,
  type ReplayedPublicationIntents,
  type RetryPolicy,
} from "../../../src/modules/publication";
import { PUBLISH_TIMEOUT_MS } from "../../../src/utils/pubsub-config";
import { PUBLICATION_RECONCILIATION_JOB_ENV } from "../../../src/jobs/reconcile-publication-intents";
import {
  createEmulatorTopics,
  EmulatorTopics,
  requireLocalEmulator,
} from "../../utils/pubsub-emulator";

/**
 * Terminal publish failures and operator replay (CMPE 48A task E4).
 *
 * The suite sends only to a local Pub/Sub emulator. Invalid rows are written
 * with SQL, as an older or a newer release could have written them.
 */

jest.setTimeout(180_000);

requireLocalEmulator();
const backendDir = join(__dirname, "..", "..", "..");

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type IntentRow = {
  id: string;
  event_id: string;
  status: string;
  envelope: Record<string, unknown>;
  attempts: number;
  next_attempt_at: Date | null;
  last_attempt_at: Date | null;
  claimed_by: string | null;
  claim_expires_at: Date | null;
  last_error: string | null;
  message_id: string | null;
  published_at: Date | null;
  failed_at: Date | null;
  updated_at: Date;
};

type ScriptResult = {
  code: number | null;
  output: string;
  replay?: ReplayedPublicationIntents & { pid: number };
};

const secrets = [
  process.env.DB_PASSWORD ?? "",
  encodeURIComponent(process.env.DB_PASSWORD ?? ""),
].filter(Boolean);
const redact = (text: string) =>
  secrets.reduce((value, secret) => value.split(secret).join("<redacted>"), text);

/** Runs the operator replay script in a new backend process. */
const runReplayScript = (databaseUrl: string, args: string[]) =>
  new Promise<ScriptResult>((resolve, reject) => {
    const child = spawn(
      join(backendDir, "node_modules/.bin/medusa"),
      ["exec", "./src/scripts/replay-publication-intents.ts", ...args],
      {
        cwd: backendDir,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          [PUBLICATION_RECONCILIATION_JOB_ENV]: "off",
          NODE_OPTIONS: "",
          TEST_TYPE: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const line = output
        .split("\n")
        .find((entry) => entry.startsWith("PUBLICATION_REPLAY "));
      resolve({
        code,
        output: redact(output),
        replay: line
          ? JSON.parse(line.slice("PUBLICATION_REPLAY ".length))
          : undefined,
      });
    });
  });

/** The order envelope padded with a three-byte character to `bytes` bytes. */
const paddedOrderEnvelope = (orderId: string, bytes: number) => {
  const { envelope } = orderPlacedIntent({
    id: orderId,
    cart_id: `cart_${orderId}`,
    created_at: "2026-11-30T09:00:00.000Z",
  });
  const empty = Buffer.byteLength(
    JSON.stringify({ ...envelope, padding: "" }),
    "utf8"
  );
  const missing = bytes - empty;
  const padded = {
    ...envelope,
    padding: "a".repeat(missing % 3) + "€".repeat(Math.floor(missing / 3)),
  };
  expect(Buffer.byteLength(JSON.stringify(padded), "utf8")).toBe(bytes);
  return padded;
};

medusaIntegrationTestRunner({
  testSuite: ({ getContainer, dbConfig, dbConnection }) => {
    let publication: PublicationModuleService;
    let topics: EmulatorTopics;
    const transports: PublicationTransport[] = [];
    const publishers: PublicationPublisher[] = [];

    const transport = (
      topicNames: Partial<EmulatorTopics["topicNames"]> = {}
    ): PublicationTransport => {
      const created = new PubSubTransport({
        projectId: topics.projectId,
        topicNames: { ...topics.topicNames, ...topicNames },
        publishTimeoutMs: PUBLISH_TIMEOUT_MS,
      });
      transports.push(created);
      return created;
    };

    const publisher = (
      publishTransport: PublicationTransport,
      options: Partial<PublicationPublisherOptions> = {}
    ) => {
      const created = new PublicationPublisher(
        { store: publication, transport: publishTransport, logger: silentLogger },
        {
          batchSize: 50,
          leaseMs: 60_000,
          pollIntervalMs: 100,
          retry: { initialDelayMs: 1_000, multiplier: 2, maxDelayMs: 60_000 },
          maxAttempts: 20,
          ...options,
        }
      );
      publishers.push(created);
      return created;
    };

    const row = async (eventId: string): Promise<IntentRow> => {
      const [intent] = await publication.listPublicationIntents({
        event_id: eventId,
      });
      return intent as unknown as IntentRow;
    };

    let rawRows = 0;
    /** Writes a pending row with SQL, without the staging checks. */
    const insertRaw = async (
      eventId: string,
      kind: "order.placed" | "approval.requested",
      envelope: unknown
    ) => {
      rawRows += 1;
      await dbConnection.raw(
        `INSERT INTO "publication_intent" ("id", "event_id", "business_event_id", "topic", "kind", "envelope", "status")
         VALUES (?, ?, ?, 'notifications', ?, CAST(? AS jsonb), 'pending')`,
        [
          `pubint_e4raw${rawRows}`,
          eventId,
          eventId,
          kind,
          JSON.stringify(envelope),
        ]
      );
    };

    const synthetic = (name: string) =>
      orderPlacedIntent({
        id: `order_e4${name}`,
        cart_id: `cart_e4${name}`,
        created_at: "2026-11-30T09:00:00.000Z",
      });

    beforeAll(async () => {
      topics = await createEmulatorTopics();
    });

    afterAll(async () => {
      await topics?.close();
    });

    beforeEach(() => {
      publication = getContainer().resolve(PUBLICATION_MODULE);
    });

    afterEach(async () => {
      await Promise.allSettled(
        publishers.splice(0).map((entry) => entry.stop())
      );
      await Promise.allSettled(
        transports.splice(0).map((entry) => entry.close())
      );
    });

    it("fails invalid rows before any publish and publishes the valid rows of the same cycle", async () => {
      const valid = [synthetic("valid1"), synthetic("valid2")];
      await publication.stagePublicationIntents(valid);
      const largest = paddedOrderEnvelope(
        "order_e4largest",
        PUBLICATION_MESSAGE_MAX_BYTES
      );
      const firstRejected = paddedOrderEnvelope(
        "order_e4oversized",
        PUBLICATION_MESSAGE_MAX_BYTES + 1
      );
      const wrongVersion = {
        ...synthetic("version2").envelope,
        version: 2,
      };
      const unknownKind = {
        ...synthetic("refunded").envelope,
        kind: "order.refunded",
      };
      await insertRaw(largest.event_id, "order.placed", largest);
      await insertRaw(firstRejected.event_id, "order.placed", firstRejected);
      await insertRaw(wrongVersion.event_id, "order.placed", wrongVersion);
      await insertRaw(unknownKind.event_id, "order.placed", unknownKind);

      await expect(publisher(transport()).drain()).resolves.toEqual({
        claimed: 6,
        published: 3,
        retried: 0,
        failed: 3,
        unscheduled: 0,
        unmarked: 0,
      });

      for (const eventId of [...valid.map((entry) => entry.event_id), largest.event_id]) {
        const [delivery] = await topics.waitForDeliveries(eventId, 1, {
          quietMs: 0,
        });
        expect((await row(eventId)).status).toBe("published");
        expect((await row(eventId)).message_id).toBe(delivery.messageId);
      }
      // The largest accepted message reaches the topic with every byte.
      expect(topics.deliveriesOf(largest.event_id)[0].bytes).toBe(
        PUBLICATION_MESSAGE_MAX_BYTES
      );
      expect(topics.deliveriesOf(largest.event_id)[0].data).toEqual(largest);

      const failed = {
        [firstRejected.event_id]:
          "MESSAGE_TOO_LARGE: the message data is 131073 bytes. The limit is 131072 bytes.",
        [wrongVersion.event_id]:
          "UNSUPPORTED_VERSION: the envelope version is 2. This publisher sends version 1.",
        [unknownKind.event_id]: "UNKNOWN_KIND: the envelope kind has no topic",
      };
      for (const [eventId, reason] of Object.entries(failed)) {
        const terminal = await row(eventId);
        expect(terminal).toEqual(
          expect.objectContaining({
            status: "failed",
            attempts: 1,
            last_error: reason,
            next_attempt_at: null,
            claimed_by: null,
            claim_expires_at: null,
            message_id: null,
            published_at: null,
          })
        );
        expect(terminal.failed_at).toBeTruthy();
      }

      // No publisher claims a failed row again, and none reached the topic.
      await sleep(1_000);
      await expect(publisher(transport()).drain()).resolves.toEqual(
        expect.objectContaining({ claimed: 0 })
      );
      for (const eventId of Object.keys(failed)) {
        expect(topics.deliveriesOf(eventId)).toEqual([]);
      }
      for (const eventId of valid.map((entry) => entry.event_id)) {
        expect(topics.deliveriesOf(eventId)).toHaveLength(1);
      }
    });

    it("fails a row on NOT_FOUND from a missing topic and publishes it once after the topic exists and an operator replays it", async () => {
      const missing = `${topics.topicNames.notifications}-missing`;
      const misconfigured = transport({ notifications: missing });
      const intent = synthetic("missingtopic");
      await publication.stagePublicationIntents([intent]);

      await expect(publisher(misconfigured).drain()).resolves.toEqual(
        expect.objectContaining({ claimed: 1, failed: 1, retried: 0 })
      );
      const terminal = await row(intent.event_id);
      expect(terminal).toEqual(
        expect.objectContaining({ status: "failed", attempts: 1 })
      );
      expect(terminal.last_error).toMatch(/^NOT_FOUND: /);
      expect(terminal.failed_at).toBeTruthy();

      // The operator creates the topic, then replays the row.
      await topics.addTopic("notifications", missing);
      const replayed = await runReplayScript(dbConfig.clientUrl, [
        "failed",
        intent.event_id,
      ]);
      expect(replayed.code).toBe(0);
      expect(replayed.replay).toEqual(
        expect.objectContaining({
          replayed: [
            expect.objectContaining({
              event_id: intent.event_id,
              previous_status: "failed",
              previous_attempts: 1,
              previous_error: terminal.last_error,
              previous_message_id: null,
            }),
          ],
          skipped: [],
        })
      );
      expect(await row(intent.event_id)).toEqual(
        expect.objectContaining({
          status: "pending",
          attempts: 0,
          failed_at: null,
          next_attempt_at: null,
          last_error: terminal.last_error,
        })
      );

      await expect(publisher(misconfigured).drain()).resolves.toEqual(
        expect.objectContaining({ claimed: 1, published: 1 })
      );
      const [delivery] = await topics.waitForDeliveries(intent.event_id, 1);
      expect(delivery.data).toEqual(intent.envelope);
      expect(await row(intent.event_id)).toEqual(
        expect.objectContaining({
          status: "published",
          attempts: 1,
          message_id: delivery.messageId,
        })
      );

      // A replay of failed rows leaves a published row alone.
      const again = await runReplayScript(dbConfig.clientUrl, [
        "failed",
        intent.event_id,
      ]);
      expect(again.code).toBe(0);
      expect(again.replay).toEqual(
        expect.objectContaining({ replayed: [], skipped: [intent.event_id] })
      );
      expect((await row(intent.event_id)).status).toBe("published");
    });

    it("fails permanent codes at once, retries transient codes within the attempt budget and never claims a terminal row again", async () => {
      const rows = {
        invalid: synthetic("invalidarg"),
        denied: synthetic("denied"),
        flaky: synthetic("flaky"),
        valid: synthetic("steady"),
      };
      await publication.stagePublicationIntents(Object.values(rows));
      // INVALID_ARGUMENT, PERMISSION_DENIED, then CANCELLED, UNKNOWN and
      // UNAVAILABLE (#140).
      const plan: Record<string, number[]> = {
        [rows.invalid.event_id]: [3],
        [rows.denied.event_id]: [7],
        [rows.flaky.event_id]: [1, 2, 14],
      };
      const inner = transport();
      const calls: string[] = [];
      const scripted: PublicationTransport = {
        async publish(message) {
          const eventId = message.attributes.event_id;
          calls.push(eventId);
          const code = plan[eventId]?.shift();
          if (code !== undefined) {
            throw Object.assign(
              new Error(`${code} injected failure for buyer@example.com`),
              { code }
            );
          }
          return inner.publish(message);
        },
        close: () => inner.close(),
      };
      const retry: RetryPolicy = {
        initialDelayMs: 200,
        multiplier: 2,
        maxDelayMs: 400,
      };
      const worker = publisher(scripted, { retry, maxAttempts: 3 });

      await expect(worker.publishOnce()).resolves.toEqual(
        expect.objectContaining({
          claimed: 4,
          published: 1,
          failed: 2,
          retried: 1,
        })
      );
      for (const attempt of [2, 3]) {
        const waiting = await row(rows.flaky.event_id);
        expect(waiting.status).toBe("pending");
        // The retry update writes next_attempt_at and updated_at from one
        // now(). last_attempt_at is the claim time, before the publish, so
        // it would add the publish time of the whole batch to the delay.
        const delay =
          new Date(waiting.next_attempt_at!).getTime() -
          new Date(waiting.updated_at).getTime();
        const ceiling = retryDelayCeilingMs(attempt - 1, retry);
        expect(delay).toBeGreaterThanOrEqual(ceiling / 2 - 1);
        expect(delay).toBeLessThanOrEqual(ceiling + 1);
        await sleep(
          new Date(waiting.next_attempt_at!).getTime() - Date.now() + 100
        );
        await expect(worker.publishOnce()).resolves.toEqual(
          expect.objectContaining({
            claimed: 1,
            ...(attempt === 3 ? { failed: 1 } : { retried: 1 }),
          })
        );
      }

      expect(await row(rows.invalid.event_id)).toEqual(
        expect.objectContaining({
          status: "failed",
          attempts: 1,
          last_error: "INVALID_ARGUMENT: 3 injected failure for <email>",
        })
      );
      expect(await row(rows.denied.event_id)).toEqual(
        expect.objectContaining({
          status: "failed",
          attempts: 1,
          last_error: "PERMISSION_DENIED: 7 injected failure for <email>",
        })
      );
      expect(await row(rows.flaky.event_id)).toEqual(
        expect.objectContaining({
          status: "failed",
          attempts: 3,
          next_attempt_at: null,
          last_error:
            "ATTEMPTS_EXHAUSTED: attempt 3 of 3 failed with UNAVAILABLE: 14 injected failure for <email>",
        })
      );
      const [delivery] = await topics.waitForDeliveries(rows.valid.event_id, 1);
      expect((await row(rows.valid.event_id)).message_id).toBe(
        delivery.messageId
      );

      // The terminal rows stay terminal.
      await sleep(1_000);
      await expect(worker.drain()).resolves.toEqual(
        expect.objectContaining({ claimed: 0 })
      );
      const count = (eventId: string) =>
        calls.filter((entry) => entry === eventId).length;
      expect([
        count(rows.invalid.event_id),
        count(rows.denied.event_id),
        count(rows.flaky.event_id),
        count(rows.valid.event_id),
      ]).toEqual([1, 1, 3, 1]);
      for (const entry of [rows.invalid, rows.denied, rows.flaky]) {
        expect(topics.deliveriesOf(entry.event_id)).toEqual([]);
      }
    });

    it("republishes a published row with the same business ID after an operator replay of published rows", async () => {
      const intent = synthetic("republish");
      await publication.stagePublicationIntents([intent]);
      await publisher(transport()).drain();
      const [first] = await topics.waitForDeliveries(intent.event_id, 1);

      const replayed = await runReplayScript(dbConfig.clientUrl, [
        "published",
        intent.event_id,
      ]);
      expect(replayed.code).toBe(0);
      expect(replayed.replay?.replayed).toEqual([
        expect.objectContaining({
          event_id: intent.event_id,
          previous_status: "published",
          previous_message_id: first.messageId,
        }),
      ]);
      // The replay record holds IDs and states only.
      expect(JSON.stringify(replayed.replay)).not.toContain("cart_e4republish");

      await publisher(transport()).drain();
      const deliveries = await topics.waitForDeliveries(intent.event_id, 2);
      expect(deliveries).toHaveLength(2);
      expect(new Set(deliveries.map((entry) => entry.messageId)).size).toBe(2);
      for (const delivery of deliveries) {
        expect(delivery.attributes.event_id).toBe(intent.event_id);
        expect(delivery.data).toEqual(intent.envelope);
      }
      expect((await row(intent.event_id)).message_id).toBe(
        deliveries[1].messageId
      );

      await expect(
        publication.replayPublicationIntents({
          allFailed: true,
          includePublished: true,
        })
      ).rejects.toThrow("Published rows are replayed only by event ID");
    });

    it("refuses to stage an envelope over the cap and to replay without a selection", async () => {
      const intent = approvalRequestedIntent({
        id: "appr_e4big",
        cart_id: "cart_e4big",
        created_at: "2026-11-30T09:00:00.000Z",
      });
      await expect(
        publication.stagePublicationIntents([
          {
            ...intent,
            envelope: {
              ...intent.envelope,
              padding: "€".repeat(43_691),
            } as typeof intent.envelope,
          },
        ])
      ).rejects.toThrow(/^The approval\.requested message is \d+ bytes\. The limit is 131072 bytes\.$/);
      expect(await row(intent.event_id)).toBeUndefined();

      await expect(publication.replayPublicationIntents({})).rejects.toThrow(
        "Name the event IDs to replay, or replay all failed rows"
      );
      for (const args of [[], ["everything"], ["all-failed", "order-x-placed"]]) {
        const refused = await runReplayScript(dbConfig.clientUrl, args);
        expect(refused.code).not.toBe(0);
        expect(refused.replay).toBeUndefined();
        expect(refused.output).toMatch(
          args[0] === "all-failed"
            ? /all-failed takes no event IDs/
            : /The first argument must be failed, all-failed, published/
        );
      }
    });
  },
});
