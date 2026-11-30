import { spawn } from "node:child_process";
import { join } from "node:path";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  DEFAULT_RETRY_POLICY,
  PublicationPublisherHost,
  type ReplayedPublicationIntents,
} from "../../../src/modules/publication";
import { QUOTE_MODULE } from "../../../src/modules/quote";
import type QuoteModuleService from "../../../src/modules/quote/service";
import {
  PUBLISH_TIMEOUT_MS,
  type EnabledPublicationPublisherConfig,
} from "../../../src/utils/pubsub-config";
import { PUBLICATION_RECONCILIATION_JOB_ENV } from "../../../src/jobs/reconcile-publication-intents";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import {
  createEmulatorTopics,
  EmulatorTopics,
  requireLocalEmulator,
} from "../../utils/pubsub-emulator";
import { sendQuote } from "../../utils/quotes";

/**
 * The worker publisher of sent quote revisions (CMPE 48A task Q1).
 *
 * The quote module hosts a second publisher for its `quote_revision` outbox
 * rows. The suite sends only to a local Pub/Sub emulator, in its own project
 * ID and topics.
 */

jest.setTimeout(180_000);

const emulatorHost = requireLocalEmulator();
const passwords = generateDemoPasswords();
const backendDir = join(__dirname, "..", "..", "..");

type RevisionRow = {
  event_id: string;
  topic: string;
  status: string;
  envelope: Record<string, unknown>;
  attempts: number;
  claimed_by: string | null;
  last_error: string | null;
  message_id: string | null;
  published_at: Date | null;
  failed_at: Date | null;
};

const secrets = [
  process.env.DB_PASSWORD ?? "",
  encodeURIComponent(process.env.DB_PASSWORD ?? ""),
].filter(Boolean);
const redact = (text: string) =>
  secrets.reduce((value, secret) => value.split(secret).join("<redacted>"), text);

/** Runs the operator replay script in a new backend process. */
const runReplayScript = (databaseUrl: string, args: string[]) =>
  new Promise<{
    code: number | null;
    output: string;
    replay?: ReplayedPublicationIntents & {
      replayed: { table: string }[];
    };
  }>((resolve, reject) => {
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

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConfig, dbConnection }) => {
    let store: DemoStore;
    let topics: EmulatorTopics;
    const hosts: PublicationPublisherHost[] = [];

    beforeAll(async () => {
      store = await seedDemoStore(api, getContainer(), passwords);
      topics = await createEmulatorTopics();
    });

    afterEach(async () => {
      await Promise.all(hosts.splice(0).map((host) => host.stop()));
    });

    afterAll(async () => {
      await topics?.close();
    });

    const quotes = () =>
      getContainer().resolve<QuoteModuleService>(QUOTE_MODULE);

    const row = async (eventId: string): Promise<RevisionRow> =>
      (
        await dbConnection.raw(
          `SELECT * FROM "quote_revision" WHERE "event_id" = ?`,
          [eventId]
        )
      ).rows[0];

    /** A buyer quote that the merchant previews and sends. */
    const sendNewQuote = async () => {
      const buyer = await store.token("buyer_a");
      const merchant = store.adminHeaders(await store.token("merchant"));
      const cart = await store.createCart("buyer_a", buyer);
      const quote = (
        await api.post(
          "/store/quotes",
          { cart_id: cart.id },
          store.headers(buyer)
        )
      ).data.quote;
      return (await sendQuote(api, quote.id, merchant)).revision as {
        event_id: string;
      };
    };

    /** The quote module publisher with the emulator topics. */
    const startHost = async (
      topicNames: Partial<EmulatorTopics["topicNames"]> = {}
    ) => {
      const lines: string[] = [];
      const config: EnabledPublicationPublisherConfig = {
        enabled: true,
        projectId: topics.projectId,
        topicNames: { ...topics.topicNames, ...topicNames },
        emulatorHost,
        publishTimeoutMs: PUBLISH_TIMEOUT_MS,
        leaseMs: 60_000,
        pollIntervalMs: 100,
        batchSize: 50,
        maxAttempts: 20,
        retry: DEFAULT_RETRY_POLICY,
      };
      const host = new PublicationPublisherHost({
        table: "quote_revision",
        store: quotes(),
        logger: {
          info: (line) => lines.push(line),
          warn: (line) => lines.push(line),
          error: (line) => lines.push(line),
        },
        config,
      });
      hosts.push(host);
      await host.start();
      return { host, lines };
    };

    const waitFor = async (check: () => Promise<boolean>, what: string) => {
      const until = Date.now() + 20_000;
      while (!(await check())) {
        if (Date.now() > until) {
          throw new Error(`Timed out waiting for ${what}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    };

    it("publishes a sent revision to quote-documents once, with the stored envelope as data", async () => {
      const revision = await sendNewQuote();
      const stored = await row(revision.event_id);
      expect(stored.status).toBe("pending");

      const { lines } = await startHost();
      const deliveries = await topics.waitForDeliveries(revision.event_id, 1);
      expect(deliveries).toHaveLength(1);
      const [delivery] = deliveries;
      expect(delivery.topic).toBe("quote-documents");
      expect(delivery.data).toEqual(stored.envelope);
      expect(delivery.attributes).toEqual({
        event_id: revision.event_id,
        kind: "quote.document.requested",
        version: "1",
      });
      await waitFor(
        async () => (await row(revision.event_id)).status === "published",
        "the published mark"
      );
      expect(await row(revision.event_id)).toEqual(
        expect.objectContaining({
          status: "published",
          attempts: 1,
          claimed_by: null,
          message_id: delivery.messageId,
        })
      );
      expect(
        topics.deliveries.filter((entry) => entry.topic === "notifications")
      ).toEqual([]);
      expect(
        lines.some(
          (line) =>
            line.startsWith("Publication publisher started") &&
            line.includes("store=quote_revision")
        )
      ).toBe(true);
      expect(
        lines.some((line) =>
          line.startsWith(`Publication published event_id=${revision.event_id} `)
        )
      ).toBe(true);
    });

    it("fails a request terminally on a missing topic, and the operator replay publishes it once", async () => {
      const revision = await sendNewQuote();
      const missing = `quote-documents-missing-${Date.now()}`;
      const { host } = await startHost({ "quote-documents": missing });
      await waitFor(
        async () => (await row(revision.event_id)).status === "failed",
        "the terminal failure"
      );
      await host.stop();
      const failed = await row(revision.event_id);
      expect(failed).toEqual(
        expect.objectContaining({ status: "failed", attempts: 1 })
      );
      expect(failed.last_error).toMatch(/^NOT_FOUND: /);
      expect(failed.failed_at).toBeTruthy();

      await topics.addTopic("quote-documents", missing);
      const replayed = await runReplayScript(dbConfig.clientUrl, [
        "failed",
        revision.event_id,
      ]);
      expect(replayed.code).toBe(0);
      expect(replayed.replay).toEqual(
        expect.objectContaining({
          replayed: [
            expect.objectContaining({
              table: "quote_revision",
              event_id: revision.event_id,
              previous_status: "failed",
              previous_attempts: 1,
              previous_error: failed.last_error,
            }),
          ],
          skipped: [],
        })
      );
      expect((await row(revision.event_id)).status).toBe("pending");

      await startHost({ "quote-documents": missing });
      const [delivery] = await topics.waitForDeliveries(revision.event_id, 1);
      expect(delivery.data).toEqual(failed.envelope);
      await waitFor(
        async () => (await row(revision.event_id)).status === "published",
        "the published mark after the replay"
      );
      expect((await row(revision.event_id)).message_id).toBe(
        delivery.messageId
      );
    });
  },
});
