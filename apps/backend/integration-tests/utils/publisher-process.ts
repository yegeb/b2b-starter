import { writeSync } from "node:fs";
import type { ExecArgs } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
  PublicationPublisher,
  PubSubTransport,
  type PublicationTransport,
} from "../../src/modules/publication";
import {
  buildPublicationPublisherConfig,
  EnabledPublicationPublisherConfig,
  PUBLICATION_PUBLISHER_ENV,
} from "../../src/utils/pubsub-config";

/**
 * A publisher in its own backend process, for the E3 restart tests.
 *
 *   medusa exec ./integration-tests/utils/publisher-process.ts
 *
 * `medusa exec` boots the application in the `server` role, so the module
 * starts no publisher of its own. `E3_PROCESS_MODE` selects what the script
 * does:
 *
 * - `role`: print whether the application started a publisher.
 * - `stop-after-ack`: claim one row, publish it and stop the process with
 *   SIGKILL right after the acknowledgement, before the row is marked.
 * - `publish-until`: start a publisher as a restarted worker does and exit
 *   after the row of `E3_EVENT_ID` is published.
 *
 * The publisher reads the same `PUBSUB_*` variables as a worker.
 * `E3_LEASE_MS` shortens the claim lease.
 */

const line = (tag: string, value: unknown) =>
  // A synchronous write reaches the pipe before SIGKILL.
  writeSync(1, `${tag} ${JSON.stringify(value)}\n`);

export default async function publisherProcess({ container }: ExecArgs) {
  const mode = process.env.E3_PROCESS_MODE;
  const publication =
    container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);

  if (mode === "role") {
    line("E3_ROLE", {
      pid: process.pid,
      worker_mode: process.env.MEDUSA_WORKER_MODE,
      publisher_started: Boolean(publication.publisher?.isStarted),
    });
    return;
  }

  // Read the configuration as a worker does. The test suites turn the
  // application publisher off, and this script runs its own publisher.
  const config = buildPublicationPublisherConfig({
    ...process.env,
    MEDUSA_WORKER_MODE: "worker",
    [PUBLICATION_PUBLISHER_ENV]: undefined,
  }) as EnabledPublicationPublisherConfig;
  if (!config.enabled) {
    line("E3_ERROR", { reason: "publisher configuration is disabled" });
    process.exit(2);
  }
  const transport = new PubSubTransport({
    projectId: config.projectId,
    topicNames: config.topicNames,
    publishTimeoutMs: config.publishTimeoutMs,
  });
  const options = {
    ...config,
    owner: `e3-${mode}-${process.pid}`,
    leaseMs: Number(process.env.E3_LEASE_MS) || config.leaseMs,
    pollIntervalMs: 200,
  };

  if (mode === "stop-after-ack") {
    const stopping: PublicationTransport = {
      async publish(message) {
        const messageId = await transport.publish(message);
        line("E3_ACKNOWLEDGED", {
          pid: process.pid,
          owner: options.owner,
          event_id: message.attributes.event_id,
          message_id: messageId,
        });
        process.kill(process.pid, "SIGKILL");
        return new Promise<string>(() => undefined);
      },
      close: () => transport.close(),
    };
    const publisher = new PublicationPublisher(
      { store: publication, transport: stopping, logger },
      { ...options, batchSize: 1 }
    );
    await publisher.publishOnce();
    line("E3_ERROR", { reason: "the process did not stop after the ack" });
    process.exit(3);
  }

  if (mode === "publish-until") {
    const eventId = process.env.E3_EVENT_ID!;
    const publisher = new PublicationPublisher(
      { store: publication, transport, logger },
      options
    );
    const startedAt = Date.now();
    publisher.start();
    const timeoutMs = Number(process.env.E3_TIMEOUT_MS) || 30_000;
    for (;;) {
      const [row] = await publication.listPublicationIntents({
        event_id: eventId,
      });
      if (row?.status === "published") {
        break;
      }
      if (Date.now() - startedAt > timeoutMs) {
        line("E3_ERROR", { reason: `${eventId} was not published` });
        process.exit(4);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await publisher.stop();
    await transport.close();
    line("E3_PUBLISHED", {
      pid: process.pid,
      owner: options.owner,
      event_id: eventId,
      waited_ms: Date.now() - startedAt,
    });
    return;
  }

  line("E3_ERROR", { reason: `unknown E3_PROCESS_MODE ${mode}` });
  process.exit(5);
}
