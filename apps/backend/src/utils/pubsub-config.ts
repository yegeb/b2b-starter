import { MedusaError } from "@medusajs/framework/utils";
import {
  PublicationTopic,
  type PublicationTopic as PublicationTopicName,
} from "../modules/publication/envelopes";
import {
  DEFAULT_RETRY_POLICY,
  type RetryPolicy,
} from "../modules/publication/retry";
import { resolveRuntimeRole } from "./runtime-role";

/**
 * Worker publisher configuration (CMPE 48A task E3).
 *
 * The environment is the only input:
 *
 * | Variable                       | Use                                                       |
 * | ------------------------------ | --------------------------------------------------------- |
 * | `PUBSUB_PROJECT_ID`            | Google Cloud project of the topics. Unset: no publisher.  |
 * | `PUBSUB_EMULATOR_HOST`         | `host:port` of a Pub/Sub emulator. The client reads it.   |
 * | `PUBSUB_TOPIC_NOTIFICATIONS`   | Topic name for `notifications`. Unset: `notifications`.   |
 * | `PUBSUB_TOPIC_QUOTE_DOCUMENTS` | Topic name for `quote-documents`. Unset: `quote-documents`. |
 * | `PUBLICATION_PUBLISHER`        | `off` stops the publisher in one process.                 |
 *
 * Only `worker` and `shared` processes publish (`MEDUSA_WORKER_MODE`). A
 * `server` process, the API, never publishes. Without an emulator host the
 * client uses Application Default Credentials, so no key file is configured.
 */

export const PUBLICATION_PUBLISHER_ENV = "PUBLICATION_PUBLISHER";

export const PUBSUB_TOPIC_ENV: Record<PublicationTopicName, string> = {
  [PublicationTopic.NOTIFICATIONS]: "PUBSUB_TOPIC_NOTIFICATIONS",
  [PublicationTopic.QUOTE_DOCUMENTS]: "PUBSUB_TOPIC_QUOTE_DOCUMENTS",
};

/** The deadline of one publish call. */
export const PUBLISH_TIMEOUT_MS = 10_000;
/** A claim outlives several publish deadlines and the mark. */
export const PUBLISH_LEASE_MS = 60_000;
/** The time between two claim cycles of one publisher. */
export const PUBLISH_POLL_INTERVAL_MS = 2_000;
/** The rows of one claim cycle. */
export const PUBLISH_BATCH_SIZE = 50;
/**
 * The attempt budget of one row (E4). With the default backoff the 19 waits
 * before the last attempt total between 421.5 s and 843 s, so a transient
 * outage shorter than about 7 minutes never makes a row terminal. A longer
 * one makes it `failed` with `ATTEMPTS_EXHAUSTED`, and an operator replays it.
 */
export const PUBLISH_MAX_ATTEMPTS = 20;

export type EnabledPublicationPublisherConfig = {
  enabled: true;
  projectId: string;
  topicNames: Record<PublicationTopicName, string>;
  /** Set when the client sends to an emulator. */
  emulatorHost?: string;
  publishTimeoutMs: number;
  leaseMs: number;
  pollIntervalMs: number;
  batchSize: number;
  maxAttempts: number;
  retry: RetryPolicy;
};

export type PublicationPublisherConfig =
  | EnabledPublicationPublisherConfig
  | {
      enabled: false;
      /** Why this process does not publish. Safe to log. */
      reason: string;
      /** True when the process role expects a publisher. */
      expected: boolean;
    };

// https://cloud.google.com/resource-manager/docs/creating-managing-projects
const PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
// https://cloud.google.com/pubsub/docs/pubsub-basics#resource_names
const TOPIC_NAME = /^[A-Za-z][A-Za-z0-9\-_.~+%]{2,254}$/;

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message);

export function buildPublicationPublisherConfig(
  env: Record<string, string | undefined> = process.env
): PublicationPublisherConfig {
  const { workerMode } = resolveRuntimeRole(env);
  if (workerMode === "server") {
    return {
      enabled: false,
      expected: false,
      reason: "the server role does not publish",
    };
  }
  if (env[PUBLICATION_PUBLISHER_ENV]?.trim() === "off") {
    return {
      enabled: false,
      expected: false,
      reason: `${PUBLICATION_PUBLISHER_ENV} is off`,
    };
  }

  const projectId = env.PUBSUB_PROJECT_ID?.trim();
  if (!projectId) {
    return {
      enabled: false,
      expected: true,
      reason: "PUBSUB_PROJECT_ID is not set",
    };
  }
  if (!PROJECT_ID.test(projectId)) {
    throw invalid(
      "PUBSUB_PROJECT_ID must be a Google Cloud project ID: 6 to 30 lowercase letters, digits or hyphens"
    );
  }

  const topicNames = {} as Record<PublicationTopicName, string>;
  for (const [topic, variable] of Object.entries(PUBSUB_TOPIC_ENV) as [
    PublicationTopicName,
    string
  ][]) {
    const name = env[variable]?.trim() || topic;
    if (!TOPIC_NAME.test(name) || name.toLowerCase().startsWith("goog")) {
      throw invalid(`${variable} must be a Pub/Sub topic name`);
    }
    topicNames[topic] = name;
  }
  if (
    topicNames[PublicationTopic.NOTIFICATIONS] ===
    topicNames[PublicationTopic.QUOTE_DOCUMENTS]
  ) {
    throw invalid(
      "PUBSUB_TOPIC_NOTIFICATIONS and PUBSUB_TOPIC_QUOTE_DOCUMENTS must name different topics"
    );
  }

  const emulatorHost = env.PUBSUB_EMULATOR_HOST?.trim() || undefined;
  return {
    enabled: true,
    projectId,
    topicNames,
    ...(emulatorHost ? { emulatorHost } : {}),
    publishTimeoutMs: PUBLISH_TIMEOUT_MS,
    leaseMs: PUBLISH_LEASE_MS,
    pollIntervalMs: PUBLISH_POLL_INTERVAL_MS,
    batchSize: PUBLISH_BATCH_SIZE,
    maxAttempts: PUBLISH_MAX_ATTEMPTS,
    retry: DEFAULT_RETRY_POLICY,
  };
}
