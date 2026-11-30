import { spawn } from "node:child_process";
import { join } from "node:path";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { MedusaError } from "@medusajs/framework/utils";
import {
  approvalRequestedEventId,
  notificationRecipientEventId,
  orderPlacedEventId,
  PUBLICATION_MODULE,
  PublicationKind,
  PublicationModuleService,
  PublicationPublisher,
  PublicationPublisherOptions,
  PubSubTransport,
  retryDelayCeilingMs,
  type PublicationMessage,
  type PublicationTransport,
  type RetryPolicy,
} from "../../../src/modules/publication";
import {
  PUBLICATION_PUBLISHER_ENV,
  PUBLISH_TIMEOUT_MS,
  PUBSUB_TOPIC_ENV,
} from "../../../src/utils/pubsub-config";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { PUBLICATION_RECONCILIATION_JOB_ENV } from "../../../src/jobs/reconcile-publication-intents";
import { orderPlacedIntent } from "../../../src/workflows/publication/__tests__/notification-fixtures";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import {
  createEmulatorTopics,
  EmulatorTopics,
  requireLocalEmulator,
  startToggleProxy,
} from "../../utils/pubsub-emulator";

jest.setTimeout(180_000);

const emulatorHost = requireLocalEmulator();
const passwords = generateDemoPasswords();
const backendDir = join(__dirname, "..", "..", "..");

const silentLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const eventually = async <T>(
  check: () => Promise<T>,
  timeoutMs = 20_000
): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ProcessResult = {
  code: number | null;
  signal: NodeJS.Signals | null;
  lines: Record<string, unknown[]>;
};

/** Runs the publisher script in a new backend process. */
const runPublisherProcess = (
  databaseUrl: string,
  env: Record<string, string>,
  secrets: string[]
) =>
  new Promise<ProcessResult>((resolve, reject) => {
    const child = spawn(
      join(backendDir, "node_modules/.bin/medusa"),
      ["exec", "./integration-tests/utils/publisher-process.ts"],
      {
        cwd: backendDir,
        env: {
          ...process.env,
          ...env,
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
    child.on("close", (code, signal) => {
      const lines: Record<string, unknown[]> = {};
      for (const entry of output.split("\n")) {
        const match = /^(E3_[A-Z_]+) (\{.*\})$/.exec(entry);
        if (match) {
          (lines[match[1]] ??= []).push(JSON.parse(match[2]));
        }
      }
      if (lines.E3_ERROR || (code !== 0 && signal !== "SIGKILL")) {
        const redacted = secrets
          .filter(Boolean)
          .reduce(
            (text, secret) => text.split(secret).join("<redacted>"),
            output
          );
        reject(
          new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            `The publisher process exited with ${code ?? signal}:\n${redacted}`
          )
        );
        return;
      }
      resolve({ code, signal, lines });
    });
  });

/** A transport that fails the first calls with the given gRPC codes. */
const failingFirst = (
  inner: PublicationTransport,
  codes: number[]
): PublicationTransport & { calls: PublicationMessage[] } => {
  const remaining = [...codes];
  const calls: PublicationMessage[] = [];
  return {
    calls,
    async publish(message) {
      calls.push(message);
      const code = remaining.shift();
      if (code !== undefined) {
        throw Object.assign(new Error(`${code} injected publish failure`), {
          code,
        });
      }
      return inner.publish(message);
    },
    close: () => inner.close(),
  };
};

/** A transport that counts publishes per event ID and waits before each one. */
const counting = (inner: PublicationTransport, delayMs = 0) => {
  const counts = new Map<string, number>();
  const transport: PublicationTransport = {
    async publish(message) {
      const eventId = message.attributes.event_id;
      counts.set(eventId, (counts.get(eventId) ?? 0) + 1);
      if (delayMs) await sleep(delayMs);
      return inner.publish(message);
    },
    close: () => inner.close(),
  };
  return { transport, counts };
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConfig }) => {
    let store: DemoStore;
    let publication: PublicationModuleService;
    let topics: EmulatorTopics;
    const transports: PublicationTransport[] = [];
    const publishers: PublicationPublisher[] = [];

    const transport = (): PublicationTransport => {
      const created = new PubSubTransport({
        projectId: topics.projectId,
        topicNames: topics.topicNames,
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
        {
          store: publication,
          transport: publishTransport,
          logger: silentLogger,
        },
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

    const row = async (eventId: string) => {
      const [intent] = await publication.listPublicationIntents({
        event_id: eventId,
      });
      return intent as typeof intent & {
        attempts: number;
        next_attempt_at: Date | null;
        last_attempt_at: Date | null;
        claimed_by: string | null;
        claim_expires_at: Date | null;
        last_error: string | null;
        message_id: string | null;
      };
    };

    const stagedRow = (eventId: string) =>
      eventually(async () => {
        const intent = await row(eventId);
        expect(intent).toBeDefined();
        return intent;
      });

    /** Commits an order through the store API and waits for its intent. */
    const placeOrder = async () => {
      const buyer = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", buyer);
      const completed = await store.completeCart(cart.id, buyer);
      expect(completed.type).toBe("order");
      // Buyer B receives the order confirmation.
      const eventId = notificationRecipientEventId(
        orderPlacedEventId(completed.order.id),
        store.fixtures.employees.buyer_b.customer_id
      );
      return {
        order: completed.order,
        cartId: cart.id,
        eventId,
        intent: await stagedRow(eventId),
      };
    };

    const redisPassword = process.env.REDIS_URL
      ? new URL(process.env.REDIS_URL).password
      : "";
    const secrets = [
      process.env.DB_PASSWORD ?? "",
      encodeURIComponent(process.env.DB_PASSWORD ?? ""),
      redisPassword,
      decodeURIComponent(redisPassword),
    ];
    const processEnv = () => ({
      PUBSUB_EMULATOR_HOST: emulatorHost,
      PUBSUB_PROJECT_ID: topics.projectId,
      [PUBSUB_TOPIC_ENV.notifications]: topics.topicNames.notifications,
      [PUBSUB_TOPIC_ENV["quote-documents"]]:
        topics.topicNames["quote-documents"],
    });

    beforeAll(async () => {
      const container = getContainer();
      const providers = describeRuntimeProviders(container);
      expect(providers.eventBus.service).toBe(
        process.env.REDIS_URL ? "RedisEventBusService" : "LocalEventBusService"
      );
      expect(providers.locking.defaultProvider).toBe(
        process.env.REDIS_URL ? "locking-redis" : "in-memory"
      );
      store = await seedDemoStore(api, container, passwords);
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

    it("starts no publisher in the test application or in a server process", async () => {
      expect(process.env[PUBLICATION_PUBLISHER_ENV]).toBe("off");
      expect(publication.publisher).toBeUndefined();

      // A server process with a full Pub/Sub configuration still publishes
      // nothing: the API role never publishes.
      const result = await runPublisherProcess(
        dbConfig.clientUrl,
        {
          ...processEnv(),
          E3_PROCESS_MODE: "role",
          [PUBLICATION_PUBLISHER_ENV]: "",
        },
        secrets
      );
      expect(result.lines.E3_ROLE).toEqual([
        expect.objectContaining({
          worker_mode: "server",
          publisher_started: false,
        }),
      ]);
    });

    it("publishes a committed approval and a placed order to the notifications topic exactly as staged", async () => {
      const buyer = await store.token("buyer_a");
      const approvalCart = await store.createCart("buyer_a", buyer);
      const [approval] = (
        await api.post(
          `/store/carts/${approvalCart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals;
      // Approver A, the only admin of Company A, receives the request.
      const approvalEventId = notificationRecipientEventId(
        approvalRequestedEventId(approval.id),
        store.fixtures.employees.approver_a.customer_id
      );
      const approvalRow = await stagedRow(approvalEventId);
      const { eventId: orderEventId, intent: orderRow } = await placeOrder();
      expect([approvalRow.status, orderRow.status]).toEqual([
        "pending",
        "pending",
      ]);
      expect(topics.deliveriesOf(approvalEventId)).toEqual([]);

      const result = await publisher(transport()).drain();
      expect(result).toEqual({
        claimed: 2,
        published: 2,
        retried: 0,
        failed: 0,
        unscheduled: 0,
        unmarked: 0,
      });

      for (const staged of [approvalRow, orderRow]) {
        const [delivery] = await topics.waitForDeliveries(staged.event_id, 1);
        expect(delivery).toEqual(
          expect.objectContaining({
            topic: "notifications",
            attributes: {
              event_id: staged.event_id,
              kind: staged.kind,
              version: "1",
            },
            data: staged.envelope,
          })
        );
        const published = await row(staged.event_id);
        expect(published).toEqual(
          expect.objectContaining({
            status: "published",
            attempts: 1,
            message_id: delivery.messageId,
            claimed_by: null,
            claim_expires_at: null,
            last_error: null,
          })
        );
        expect(published.published_at).toBeTruthy();
      }
      expect(
        topics.deliveries.filter((entry) => entry.topic === "quote-documents")
      ).toEqual([]);
      expect((await row(approvalEventId)).envelope).toEqual(
        expect.objectContaining({ kind: PublicationKind.APPROVAL_REQUESTED })
      );

      // A published row is never claimed again.
      await expect(publisher(transport()).drain()).resolves.toEqual(
        expect.objectContaining({ claimed: 0 })
      );
      await sleep(500);
      expect(topics.deliveriesOf(orderEventId)).toHaveLength(1);
    });

    it("publishes the pending row after an unreachable Pub/Sub endpoint recovers", async () => {
      const proxy = await startToggleProxy(emulatorHost);
      try {
        // The client reads the endpoint when it is created.
        const previous = process.env.PUBSUB_EMULATOR_HOST;
        process.env.PUBSUB_EMULATOR_HOST = proxy.address;
        let unreachable: PublicationTransport;
        try {
          unreachable = transport();
        } finally {
          process.env.PUBSUB_EMULATOR_HOST = previous;
        }
        const retry: RetryPolicy = {
          initialDelayMs: 1_000,
          multiplier: 2,
          maxDelayMs: 4_000,
        };
        const worker = publisher(unreachable, { retry });

        // The order commits while the endpoint is down.
        const { eventId } = await placeOrder();
        const attemptStarted = Date.now();
        const first = await worker.publishOnce();
        // The row records the claim time as its last attempt and schedules the
        // retry when the failed publish returns, so the gap also holds the
        // duration of that attempt.
        const attemptDuration = Date.now() - attemptStarted;
        expect(first).toEqual(
          expect.objectContaining({ claimed: 1, retried: 1, published: 0 })
        );
        const failed = await row(eventId);
        expect(failed).toEqual(
          expect.objectContaining({
            status: "pending",
            attempts: 1,
            claimed_by: null,
            claim_expires_at: null,
          })
        );
        expect(failed.last_error).toMatch(/^UNAVAILABLE: /);
        const delay =
          new Date(failed.next_attempt_at!).getTime() -
          new Date(failed.last_attempt_at!).getTime();
        expect(delay).toBeGreaterThanOrEqual(retry.initialDelayMs / 2);
        expect(delay).toBeLessThanOrEqual(
          retry.initialDelayMs + attemptDuration + 50
        );
        // The row waits for its retry time.
        await expect(worker.publishOnce()).resolves.toEqual(
          expect.objectContaining({ claimed: 0 })
        );
        expect(topics.deliveriesOf(eventId)).toEqual([]);

        await proxy.up();
        worker.start();
        const [delivery] = await topics.waitForDeliveries(eventId, 1, {
          timeoutMs: 30_000,
        });
        const recovered = await eventually(async () => {
          const current = await row(eventId);
          expect(current.status).toBe("published");
          return current;
        });
        expect(recovered.message_id).toBe(delivery.messageId);
        expect(recovered.attempts).toBeGreaterThanOrEqual(2);
        expect(delivery.data).toEqual(failed.envelope);
        await worker.stop();
        expect(topics.deliveriesOf(eventId)).toHaveLength(1);
      } finally {
        await proxy.close();
      }
    });

    it("republishes with the same business ID after a worker stops between the acknowledgement and the mark", async () => {
      const { eventId, intent } = await placeOrder();
      // Long enough for the checks below to run inside the lease.
      const leaseMs = 10_000;

      const stopped = await runPublisherProcess(
        dbConfig.clientUrl,
        {
          ...processEnv(),
          E3_PROCESS_MODE: "stop-after-ack",
          E3_LEASE_MS: String(leaseMs),
        },
        secrets
      );
      expect(stopped.signal).toBe("SIGKILL");
      const [acknowledged] = stopped.lines.E3_ACKNOWLEDGED as {
        owner: string;
        event_id: string;
        message_id: string;
      }[];
      expect(acknowledged.event_id).toBe(eventId);

      // The row still holds the claim of the stopped process.
      const held = await row(eventId);
      expect(held).toEqual(
        expect.objectContaining({
          status: "pending",
          attempts: 1,
          claimed_by: acknowledged.owner,
          message_id: null,
          published_at: null,
        })
      );
      // A publisher that runs while the lease is live does not take the row.
      await expect(publisher(transport()).publishOnce()).resolves.toEqual(
        expect.objectContaining({ claimed: 0 })
      );
      expect(new Date(held.claim_expires_at!).getTime()).toBeGreaterThan(
        Date.now()
      );

      // The topic has the acknowledged message.
      const [first] = await topics.waitForDeliveries(eventId, 1);
      expect(first.messageId).toBe(acknowledged.message_id);

      // The restarted worker, a new process, republishes after the lease.
      const restarted = await runPublisherProcess(
        dbConfig.clientUrl,
        {
          ...processEnv(),
          E3_PROCESS_MODE: "publish-until",
          E3_EVENT_ID: eventId,
          E3_LEASE_MS: String(leaseMs),
        },
        secrets
      );
      expect(restarted.code).toBe(0);
      expect(restarted.lines.E3_PUBLISHED).toHaveLength(1);

      const deliveries = await topics.waitForDeliveries(eventId, 2);
      expect(deliveries).toHaveLength(2);
      expect(new Set(deliveries.map((entry) => entry.messageId)).size).toBe(2);
      for (const delivery of deliveries) {
        expect(delivery.topic).toBe("notifications");
        expect(delivery.attributes.event_id).toBe(eventId);
        expect(delivery.data).toEqual(intent.envelope);
      }
      const published = await row(eventId);
      expect(published).toEqual(
        expect.objectContaining({
          status: "published",
          attempts: 2,
          message_id: deliveries[1].messageId,
          claimed_by: null,
        })
      );
    });

    it("backs off within the bound on transient errors and then publishes once", async () => {
      const buyer = await store.token("buyer_a");
      const cart = await store.createCart("buyer_a", buyer);
      const [approval] = (
        await api.post(
          `/store/carts/${cart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals;
      const eventId = notificationRecipientEventId(
        approvalRequestedEventId(approval.id),
        store.fixtures.employees.approver_a.customer_id
      );
      await stagedRow(eventId);

      const retry: RetryPolicy = {
        initialDelayMs: 400,
        multiplier: 2,
        maxDelayMs: 1_000,
      };
      // UNAVAILABLE, DEADLINE_EXCEEDED, RESOURCE_EXHAUSTED, ABORTED, INTERNAL.
      const codes = [14, 4, 8, 10, 13];
      const flaky = failingFirst(transport(), codes);
      const worker = publisher(flaky, { retry });

      const observed: { code: string; delay: number; ceiling: number }[] = [];
      for (let attempt = 1; attempt <= codes.length; attempt++) {
        await expect(worker.publishOnce()).resolves.toEqual(
          expect.objectContaining({ claimed: 1, retried: 1 })
        );
        const failed = await row(eventId);
        expect(failed.attempts).toBe(attempt);
        expect(failed.status).toBe("pending");
        const delay =
          new Date(failed.next_attempt_at!).getTime() -
          new Date(failed.last_attempt_at!).getTime();
        const ceiling = retryDelayCeilingMs(attempt, retry);
        observed.push({
          code: failed.last_error!.split(":")[0],
          delay,
          ceiling,
        });
        // The database applies the delay to its own clock, within a few ms.
        expect(delay).toBeGreaterThanOrEqual(ceiling / 2 - 5);
        expect(delay).toBeLessThanOrEqual(ceiling + 50);
        expect(delay).toBeLessThanOrEqual(retry.maxDelayMs + 50);

        // Before the retry time no claim takes the row.
        await expect(worker.publishOnce()).resolves.toEqual(
          expect.objectContaining({ claimed: 0 })
        );
        await sleep(
          new Date(failed.next_attempt_at!).getTime() - Date.now() + 100
        );
      }
      expect(observed.map((entry) => entry.code)).toEqual([
        "UNAVAILABLE",
        "DEADLINE_EXCEEDED",
        "RESOURCE_EXHAUSTED",
        "ABORTED",
        "INTERNAL",
      ]);
      expect(observed.map((entry) => entry.ceiling)).toEqual([
        400, 800, 1_000, 1_000, 1_000,
      ]);

      await expect(worker.publishOnce()).resolves.toEqual(
        expect.objectContaining({ claimed: 1, published: 1 })
      );
      expect(flaky.calls).toHaveLength(codes.length + 1);
      const [delivery] = await topics.waitForDeliveries(eventId, 1);
      expect(await row(eventId)).toEqual(
        expect.objectContaining({
          status: "published",
          attempts: codes.length + 1,
          message_id: delivery.messageId,
        })
      );
    });

    it("never lets two workers publish the same row in one claim cycle", async () => {
      const synthetic = Array.from({ length: 60 }, (_, index) =>
        orderPlacedIntent({
          id: `order_e3race${String(index).padStart(2, "0")}`,
          cart_id: `cart_e3race${index}`,
          created_at: new Date(Date.UTC(2026, 10, 29, 12, 0, 0, index)),
        })
      );
      await publication.stagePublicationIntents(synthetic);

      // Concurrent claims take disjoint rows.
      const claims = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          publication.claimPublicationIntents({
            owner: `e3-claim-${index}`,
            limit: 60,
            leaseMs: 1_000,
          })
        )
      );
      const claimedIds = claims.flat().map((entry) => entry.event_id);
      expect(claimedIds).toHaveLength(60);
      expect(new Set(claimedIds).size).toBe(60);
      // A live lease keeps the rows from every other claim.
      await expect(
        publication.claimPublicationIntents({
          owner: "e3-claim-late",
          limit: 60,
          leaseMs: 1_000,
        })
      ).resolves.toEqual([]);
      await sleep(1_200);

      // Two workers drain the rows whose leases ended, in parallel.
      const a = counting(transport(), 20);
      const b = counting(transport(), 20);
      const workerA = publisher(a.transport, {
        batchSize: 10,
        owner: "e3-worker-a",
      });
      const workerB = publisher(b.transport, {
        batchSize: 10,
        owner: "e3-worker-b",
      });
      const [resultA, resultB] = await Promise.all([
        workerA.drain(),
        workerB.drain(),
      ]);
      expect(resultA.published + resultB.published).toBe(60);
      expect(resultA.published).toBeGreaterThan(0);
      expect(resultB.published).toBeGreaterThan(0);
      for (const intent of synthetic) {
        const total =
          (a.counts.get(intent.event_id) ?? 0) +
          (b.counts.get(intent.event_id) ?? 0);
        expect({ event_id: intent.event_id, publishes: total }).toEqual({
          event_id: intent.event_id,
          publishes: 1,
        });
      }
      for (const intent of synthetic) {
        const deliveries = await topics.waitForDeliveries(intent.event_id, 1, {
          quietMs: 0,
        });
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0].data).toEqual(intent.envelope);
      }
      await sleep(1_000);
      for (const intent of synthetic) {
        expect(topics.deliveriesOf(intent.event_id)).toHaveLength(1);
      }
      const rows = await publication.listPublicationIntents({
        event_id: synthetic.map((intent) => intent.event_id),
      });
      expect(rows.every((entry) => entry.status === "published")).toBe(true);
      // One expired claim and one publish claim per row.
      expect(
        rows.every(
          (entry) => (entry as unknown as { attempts: number }).attempts === 2
        )
      ).toBe(true);
    });
  },
});
