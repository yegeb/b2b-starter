import { randomBytes } from "node:crypto";
import { createServer, connect, type Server, type Socket } from "node:net";
import { PubSub, type Subscription } from "@google-cloud/pubsub";
import { MedusaError } from "@medusajs/framework/utils";
import {
  EMULATOR_CLIENT_OPTIONS,
  PUBLICATION_TOPICS,
  type PublicationTopic,
} from "../../src/modules/publication";

/**
 * Pub/Sub emulator fixtures for the publisher tests (CMPE 48A task E3).
 *
 * The tests send only to a local emulator. Each run uses its own project ID
 * and topic names, so runs that share one emulator do not see each other.
 */

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

/** The emulator `host:port`. Throws unless it is a loopback address. */
export const requireLocalEmulator = (): string => {
  const host = process.env.PUBSUB_EMULATOR_HOST?.trim();
  if (!host) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "The publisher tests need PUBSUB_EMULATOR_HOST to point at a local Pub/Sub emulator"
    );
  }
  const hostname = host
    .replace(/^https?:\/\//, "")
    .replace(/:\d+$/, "")
    .toLowerCase();
  if (!LOOPBACK_HOSTS.includes(hostname)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `PUBSUB_EMULATOR_HOST must be a loopback address, not ${hostname}`
    );
  }
  return host;
};

export type Delivery = {
  topic: PublicationTopic;
  messageId: string;
  attributes: Record<string, string>;
  /** The decoded JSON data. */
  data: unknown;
  /** The byte length of the message data. */
  bytes: number;
  /** Arrival time in milliseconds since the epoch. */
  receivedAt: number;
};

export type EmulatorTopics = {
  projectId: string;
  topicNames: Record<PublicationTopic, string>;
  /** Every delivery so far, in arrival order. */
  deliveries: Delivery[];
  deliveriesOf(eventId: string): Delivery[];
  /**
   * Creates the topic `name` and an observer for it later, for example after
   * a test published to the topic while it did not exist.
   */
  addTopic(topic: PublicationTopic, name: string): Promise<void>;
  /** Waits until `eventId` has `count` deliveries, then a quiet period. */
  waitForDeliveries(
    eventId: string,
    count: number,
    options?: { timeoutMs?: number; quietMs?: number }
  ): Promise<Delivery[]>;
  close(): Promise<void>;
};

/**
 * Creates one topic per logical topic and one observer subscription for each.
 * The observer acknowledges every message, so each publish is one delivery.
 */
export async function createEmulatorTopics(): Promise<EmulatorTopics> {
  requireLocalEmulator();
  const runId = randomBytes(4).toString("hex");
  const projectId = `e3-test-${runId}`;
  const topicNames = Object.fromEntries(
    PUBLICATION_TOPICS.map((topic) => [topic, `${topic}-${runId}`])
  ) as Record<PublicationTopic, string>;
  const client = new PubSub({ projectId, ...EMULATOR_CLIENT_OPTIONS });
  const deliveries: Delivery[] = [];
  const subscriptions: Subscription[] = [];

  const observe = async (topic: PublicationTopic, name: string) => {
    const [created] = await client.createTopic(name);
    const [subscription] = await created.createSubscription(
      `${name}-observer`,
      { ackDeadlineSeconds: 10 }
    );
    subscription.on("message", (message) => {
      deliveries.push({
        topic,
        messageId: message.id,
        attributes: { ...message.attributes },
        data: JSON.parse(message.data.toString("utf8")),
        bytes: message.data.length,
        receivedAt: Date.now(),
      });
      message.ack();
    });
    subscription.on("error", () => undefined);
    subscriptions.push(subscription);
  };

  for (const topic of PUBLICATION_TOPICS) {
    await observe(topic, topicNames[topic]);
  }

  const deliveriesOf = (eventId: string) =>
    deliveries.filter((delivery) => delivery.attributes.event_id === eventId);

  return {
    projectId,
    topicNames,
    deliveries,
    deliveriesOf,
    addTopic: observe,
    async waitForDeliveries(eventId, count, options = {}) {
      const { timeoutMs = 20_000, quietMs = 1_000 } = options;
      const until = Date.now() + timeoutMs;
      while (deliveriesOf(eventId).length < count) {
        if (Date.now() > until) {
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            `${eventId} has ${
              deliveriesOf(eventId).length
            } of ${count} deliveries`
          );
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // A later duplicate would arrive in this period.
      await new Promise((resolve) => setTimeout(resolve, quietMs));
      return deliveriesOf(eventId);
    },
    async close() {
      await Promise.allSettled(
        subscriptions.map((subscription) => subscription.close())
      );
      await client.close();
    },
  };
}

export type ToggleProxy = {
  /** `host:port` of the proxy. */
  address: string;
  up(): Promise<void>;
  /** Refuses new connections and drops the open ones. */
  down(): Promise<void>;
  close(): Promise<void>;
};

/**
 * A TCP proxy to the emulator that starts down. While it is down, a client
 * gets connection errors, as when the Pub/Sub endpoint is unreachable.
 */
export async function startToggleProxy(target: string): Promise<ToggleProxy> {
  const [targetHost, targetPort] = [
    target.replace(/:\d+$/, ""),
    Number(target.split(":").pop()),
  ];
  const sockets = new Set<Socket>();
  let server: Server | undefined;
  const newServer = () =>
    createServer((client) => {
      const upstream = connect(targetPort, targetHost);
      sockets.add(client);
      sockets.add(upstream);
      const drop = () => {
        client.destroy();
        upstream.destroy();
        sockets.delete(client);
        sockets.delete(upstream);
      };
      client.on("error", drop).on("close", drop);
      upstream.on("error", drop).on("close", drop);
      client.pipe(upstream).pipe(client);
    });

  // Reserve a free port, then release it so the proxy starts down.
  const port = await new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      probe.close(() =>
        resolve(typeof address === "object" && address ? address.port : 0)
      );
    });
  });

  const down = async () => {
    const current = server;
    server = undefined;
    sockets.forEach((socket) => socket.destroy());
    sockets.clear();
    if (current) {
      await new Promise<void>((resolve) => current.close(() => resolve()));
    }
  };

  return {
    address: `127.0.0.1:${port}`,
    async up() {
      if (server) return;
      const next = newServer();
      await new Promise<void>((resolve, reject) => {
        next.once("error", reject);
        next.listen(port, "127.0.0.1", () => resolve());
      });
      server = next;
    },
    down,
    close: down,
  };
}
