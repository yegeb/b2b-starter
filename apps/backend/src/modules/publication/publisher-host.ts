import type { PublicationPublisherConfig } from "../../utils/pubsub-config";
import type { PublicationOutboxTable } from "./outbox-store";
import {
  PublicationPublisher,
  type PublicationIntentStore,
  type PublisherLogger,
} from "./publisher";
import { PubSubTransport, type PublicationTransport } from "./transport";

/**
 * Starts and stops the worker publisher of one outbox table (CMPE 48A tasks
 * E3 and Q1). The publication module hosts the publisher of
 * `publication_intent`, and the quote module hosts the publisher of
 * `quote_revision`. A `worker` or `shared` process with a Pub/Sub project
 * therefore runs one publisher for each table. Each publisher has its own
 * Pub/Sub client and claims rows of its own table only.
 *
 * Medusa calls `start` from the module's application start hook and `stop`
 * from its shutdown hooks.
 */
export class PublicationPublisherHost {
  protected publisher_: PublicationPublisher | undefined;
  protected transport_: PublicationTransport | undefined;

  constructor(
    protected readonly deps: {
      table: PublicationOutboxTable;
      store: PublicationIntentStore;
      logger: PublisherLogger;
      /** Undefined when the module has no publisher option, as in tests. */
      config: PublicationPublisherConfig | undefined;
    }
  ) {}

  /** The publisher of this process, when the configuration enables one. */
  get publisher(): PublicationPublisher | undefined {
    return this.publisher_;
  }

  async start(): Promise<void> {
    const { config, logger, store, table } = this.deps;
    if (!config || this.publisher_) {
      return;
    }
    if (!config.enabled) {
      const message = `Publication publisher disabled: ${config.reason}. Pending publication intents stay pending. store=${table}`;
      if (config.expected) {
        logger.warn(message);
      } else {
        logger.info(message);
      }
      return;
    }
    try {
      this.transport_ = new PubSubTransport({
        projectId: config.projectId,
        topicNames: config.topicNames,
        publishTimeoutMs: config.publishTimeoutMs,
      });
      this.publisher_ = new PublicationPublisher(
        { store, transport: this.transport_, logger },
        { ...config, store: table }
      );
      logger.info(
        `Publication publisher target project=${config.projectId} ` +
          `topics=${Object.values(config.topicNames).join(",")} ` +
          `emulator=${config.emulatorHost ? "yes" : "no"} store=${table}`
      );
      this.publisher_.start();
    } catch (error) {
      // Medusa ignores errors from application hooks, so log this one.
      logger.error(
        `Publication publisher did not start: ${
          (error as Error).message
        } store=${table}`,
        error
      );
      throw error;
    }
  }

  async stop(): Promise<void> {
    const publisher = this.publisher_;
    const transport = this.transport_;
    this.publisher_ = undefined;
    this.transport_ = undefined;
    await publisher?.stop();
    await transport?.close();
  }
}
