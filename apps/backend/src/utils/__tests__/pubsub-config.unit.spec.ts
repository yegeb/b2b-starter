import {
  buildPublicationPublisherConfig,
  PUBLISH_LEASE_MS,
  PUBLISH_MAX_ATTEMPTS,
  PUBLISH_TIMEOUT_MS,
} from "../pubsub-config";
import { DEFAULT_RETRY_POLICY } from "../../modules/publication/retry";

const project = { PUBSUB_PROJECT_ID: "b2b-local-test" };

describe("buildPublicationPublisherConfig", () => {
  it("never publishes from the server role, also with a project", () => {
    expect(
      buildPublicationPublisherConfig({
        ...project,
        MEDUSA_WORKER_MODE: "server",
      })
    ).toEqual({
      enabled: false,
      expected: false,
      reason: "the server role does not publish",
    });
  });

  it.each(["worker", "shared", undefined])(
    "publishes from the %s role with the logical topic names by default",
    (mode) => {
      expect(
        buildPublicationPublisherConfig({
          ...project,
          MEDUSA_WORKER_MODE: mode,
        })
      ).toEqual({
        enabled: true,
        projectId: "b2b-local-test",
        topicNames: {
          notifications: "notifications",
          "quote-documents": "quote-documents",
        },
        publishTimeoutMs: PUBLISH_TIMEOUT_MS,
        leaseMs: PUBLISH_LEASE_MS,
        pollIntervalMs: 2_000,
        batchSize: 50,
        maxAttempts: PUBLISH_MAX_ATTEMPTS,
        retry: DEFAULT_RETRY_POLICY,
      });
    }
  );

  it("reads the topic names and the emulator host", () => {
    const config = buildPublicationPublisherConfig({
      ...project,
      MEDUSA_WORKER_MODE: "worker",
      PUBSUB_EMULATOR_HOST: "localhost:8085",
      PUBSUB_TOPIC_NOTIFICATIONS: " b2b-notifications ",
      PUBSUB_TOPIC_QUOTE_DOCUMENTS: "b2b-quote-documents",
    });
    expect(config).toEqual(
      expect.objectContaining({
        enabled: true,
        emulatorHost: "localhost:8085",
        topicNames: {
          notifications: "b2b-notifications",
          "quote-documents": "b2b-quote-documents",
        },
      })
    );
  });

  it("warns that a worker without a project does not publish", () => {
    expect(
      buildPublicationPublisherConfig({ MEDUSA_WORKER_MODE: "worker" })
    ).toEqual({
      enabled: false,
      expected: true,
      reason: "PUBSUB_PROJECT_ID is not set",
    });
  });

  it("stops the publisher in one process when it is off", () => {
    expect(
      buildPublicationPublisherConfig({
        ...project,
        PUBLICATION_PUBLISHER: "off",
      })
    ).toEqual(expect.objectContaining({ enabled: false, expected: false }));
  });

  it("keeps lease longer than several publish deadlines", () => {
    expect(PUBLISH_LEASE_MS).toBeGreaterThanOrEqual(3 * PUBLISH_TIMEOUT_MS);
  });

  it.each([
    [{ PUBSUB_PROJECT_ID: "Bad_Project" }, "PUBSUB_PROJECT_ID"],
    [
      { ...project, PUBSUB_TOPIC_NOTIFICATIONS: "goog-topic" },
      "PUBSUB_TOPIC_NOTIFICATIONS",
    ],
    [
      { ...project, PUBSUB_TOPIC_QUOTE_DOCUMENTS: "1-starts-with-digit" },
      "PUBSUB_TOPIC_QUOTE_DOCUMENTS",
    ],
    [
      {
        ...project,
        PUBSUB_TOPIC_NOTIFICATIONS: "same",
        PUBSUB_TOPIC_QUOTE_DOCUMENTS: "same",
      },
      "must name different topics",
    ],
  ])("rejects the invalid setting %j", (env, message) => {
    expect(() => buildPublicationPublisherConfig(env)).toThrow(message);
  });
});
