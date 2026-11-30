/**
 * Pub/Sub emulator REST helpers for the trigger tests (CMPE 48A task E4).
 *
 * The tests reach only a local emulator. Each run uses its own project ID,
 * so runs that share one emulator do not see each other.
 */

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "::1", "[::1]"];

/** The emulator `host:port`. Throws unless it is a loopback address. */
export const requireLoopbackEmulator = (): string => {
  const host = process.env.PUBSUB_EMULATOR_HOST?.trim();
  if (!host) {
    throw new Error(
      "The trigger emulator tests need PUBSUB_EMULATOR_HOST to point at a local Pub/Sub emulator"
    );
  }
  const name = host.replace(/^https?:\/\//, "").replace(/:\d+$/, "").toLowerCase();
  if (!LOOPBACK_HOSTS.includes(name)) {
    throw new Error(`PUBSUB_EMULATOR_HOST must be a loopback address, not ${name}`);
  }
  return host;
};

export type PulledMessage = {
  ackId: string;
  message: {
    data?: string;
    attributes?: Record<string, string>;
    messageId: string;
  };
  deliveryAttempt?: number;
};

export class EmulatorProject {
  readonly host: string;
  readonly projectId: string;

  constructor(host: string, projectId: string) {
    this.host = host;
    this.projectId = projectId;
  }

  topicPath(name: string) {
    return `projects/${this.projectId}/topics/${name}`;
  }

  subscriptionPath(name: string) {
    return `projects/${this.projectId}/subscriptions/${name}`;
  }

  private async call<T>(path: string, method: string, body?: unknown): Promise<T> {
    const response = await fetch(`http://${this.host}/v1/${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${path} returned ${response.status}: ${text}`);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  createTopic(name: string) {
    return this.call(this.topicPath(name), "PUT");
  }

  createPushSubscription(
    name: string,
    topic: string,
    endpoint: string,
    extra: Record<string, unknown> = {}
  ) {
    return this.call(this.subscriptionPath(name), "PUT", {
      topic: this.topicPath(topic),
      ackDeadlineSeconds: 10,
      pushConfig: { pushEndpoint: endpoint },
      ...extra,
    });
  }

  createPullSubscription(name: string, topic: string) {
    return this.call(this.subscriptionPath(name), "PUT", {
      topic: this.topicPath(topic),
      ackDeadlineSeconds: 10,
    });
  }

  /** Publishes the messages in one request and returns their message IDs. */
  async publish(
    topic: string,
    messages: { data: Buffer; attributes?: Record<string, string> }[]
  ): Promise<string[]> {
    const { messageIds } = await this.call<{ messageIds: string[] }>(
      `${this.topicPath(topic)}:publish`,
      "POST",
      {
        messages: messages.map((message) => ({
          data: message.data.toString("base64"),
          attributes: message.attributes ?? {},
        })),
      }
    );
    return messageIds;
  }

  async pull(subscription: string): Promise<PulledMessage[]> {
    const { receivedMessages = [] } = await this.call<{
      receivedMessages?: PulledMessage[];
    }>(`${this.subscriptionPath(subscription)}:pull`, "POST", {
      maxMessages: 10,
    });
    if (receivedMessages.length) {
      await this.call(`${this.subscriptionPath(subscription)}:acknowledge`, "POST", {
        ackIds: receivedMessages.map((entry) => entry.ackId),
      });
    }
    return receivedMessages;
  }
}
