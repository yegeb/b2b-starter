import { PubSub, type Topic } from "@google-cloud/pubsub";
import {
  PUBLICATION_TOPICS,
  type PublicationEnvelope,
  type PublicationTopic,
} from "./envelopes";

/**
 * Pub/Sub transport of the worker publisher (CMPE 48A task E3).
 *
 * The publisher sends each envelope through this small interface. The
 * production adapter wraps the official `@google-cloud/pubsub` client. Tests
 * wrap the same adapter to inject failures or a process stop.
 */

/** One message for one logical topic. */
export type PublicationMessage = {
  topic: PublicationTopic;
  /** The UTF-8 JSON of the envelope. */
  data: Buffer;
  attributes: Record<string, string>;
};

export interface PublicationTransport {
  /**
   * Publish one message and return the Pub/Sub message ID. The promise
   * resolves only after the topic acknowledges the message.
   */
  publish(message: PublicationMessage): Promise<string>;
  /** Send buffered messages and release the client. */
  close(): Promise<void>;
}

/**
 * The message for one envelope. The data is the envelope JSON. The
 * attributes repeat the business event ID, the kind and the envelope version,
 * so a consumer can deduplicate without decoding the data.
 */
export const publicationMessage = (intent: {
  topic: PublicationTopic;
  envelope: PublicationEnvelope;
}): PublicationMessage => ({
  topic: intent.topic,
  data: Buffer.from(JSON.stringify(intent.envelope), "utf8"),
  attributes: {
    event_id: intent.envelope.event_id,
    kind: intent.envelope.kind,
    version: String(intent.envelope.version),
  },
});

export type PubSubTransportOptions = {
  projectId: string;
  /** The Pub/Sub topic name of each logical topic. */
  topicNames: Record<PublicationTopic, string>;
  /**
   * The deadline of one publish call. The client does not retry inside the
   * call, so one claim makes one publish attempt. The publisher schedules the
   * next attempt.
   */
  publishTimeoutMs: number;
};

/**
 * With an emulator, the auth library still resolves the universe domain
 * through Application Default Credentials, which probes the Compute Engine
 * metadata server. The default universe domain skips that lookup. The client
 * stays in emulator mode and sends no credentials.
 */
export const EMULATOR_CLIENT_OPTIONS = {
  clientOptions: { universeDomain: "googleapis.com" },
};

/**
 * The production transport. The client reads `PUBSUB_EMULATOR_HOST` itself
 * and then sends to the emulator without credentials. Otherwise it uses
 * Application Default Credentials, for example Workload Identity. No key file
 * is read.
 */
export class PubSubTransport implements PublicationTransport {
  private readonly client: PubSub;
  private readonly topics = new Map<PublicationTopic, Topic>();

  constructor(private readonly options: PubSubTransportOptions) {
    this.client = new PubSub({
      projectId: options.projectId,
      ...(process.env.PUBSUB_EMULATOR_HOST?.trim()
        ? EMULATOR_CLIENT_OPTIONS
        : {}),
    });
  }

  private topic(name: PublicationTopic): Topic {
    let topic = this.topics.get(name);
    if (!topic) {
      topic = this.client.topic(this.options.topicNames[name], {
        batching: { maxMessages: 100, maxMilliseconds: 10 },
        gaxOpts: { timeout: this.options.publishTimeoutMs, retry: null },
      });
      this.topics.set(name, topic);
    }
    return topic;
  }

  async publish(message: PublicationMessage): Promise<string> {
    return this.topic(message.topic).publishMessage({
      data: message.data,
      attributes: message.attributes,
    });
  }

  async close(): Promise<void> {
    await Promise.allSettled(
      PUBLICATION_TOPICS.map((name) => this.topics.get(name)?.flush())
    );
    await this.client.close();
  }
}
