import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import * as functions from "@google-cloud/functions-framework";
import { getTestServer } from "@google-cloud/functions-framework/testing";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attributesOf, validFixture } from "../../test/fixtures.ts";
import { Topic, type Envelope } from "./contract.ts";
import { InMemoryProcessedEventStore, InMemoryRejectionStore } from "./stores.ts";
import { createPubSubTrigger } from "./trigger.ts";

/**
 * The trigger behind the real Functions Framework HTTP server, with the two
 * request shapes that reach a function: the binary CloudEvent of an Eventarc
 * trigger and the raw push request of the Pub/Sub emulator.
 */

const order = validFixture("order-placed").envelope;
const failing = new Set<string>();
const rejections = new InMemoryRejectionStore();
const handled: string[] = [];

const trigger = createPubSubTrigger({
  name: "framework-unit",
  topic: Topic.NOTIFICATIONS,
  receipts: new InMemoryProcessedEventStore(),
  rejections,
  logger: () => undefined,
  async handle(envelope) {
    if (failing.has(envelope.event_id)) {
      throw new Error("provider timeout for buyer@example.com");
    }
    handled.push(envelope.event_id);
  },
});
functions.cloudEvent("e4FrameworkUnit", trigger.cloudEventFunction);

let server: Server;
let base: string;

beforeAll(async () => {
  server = getTestServer("e4FrameworkUnit");
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

const message = (envelope: Envelope | string, messageId: string) => ({
  data: Buffer.from(
    typeof envelope === "string" ? envelope : JSON.stringify(envelope),
    "utf8"
  ).toString("base64"),
  attributes: typeof envelope === "string" ? {} : attributesOf(envelope),
  messageId,
  publishTime: new Date().toISOString(),
});

/** A binary-mode CloudEvent, as an Eventarc Pub/Sub trigger sends it. */
const eventarc = (envelope: Envelope | string, messageId: string) =>
  fetch(`${base}/`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "ce-specversion": "1.0",
      "ce-id": messageId,
      "ce-source": "//pubsub.googleapis.com/projects/e4-local/topics/notifications",
      "ce-type": "google.cloud.pubsub.topic.v1.messagePublished",
      "ce-time": new Date().toISOString(),
    },
    body: JSON.stringify({
      message: message(envelope, messageId),
      subscription: "projects/e4-local/subscriptions/eventarc-us-central1-trigger",
    }),
  });

/** A raw push request, as the Pub/Sub emulator sends it. */
const emulatorPush = (envelope: Envelope | string, messageId: string) =>
  fetch(`${base}/projects/e4-local/topics/notifications`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      message: message(envelope, messageId),
      subscription: "projects/e4-local/subscriptions/notifications-push",
    }),
  });

describe("trigger behind the Functions Framework", () => {
  it("answers 204 to an Eventarc CloudEvent and to an emulator push, and runs the handler once per event ID", async () => {
    const first = await eventarc(order, "101");
    expect(first.status).toBe(204);
    const duplicate = await emulatorPush(order, "102");
    expect(duplicate.status).toBe(204);
    const approval = validFixture("approval-requested").envelope;
    expect((await emulatorPush(approval, "103")).status).toBe(204);
    expect(handled).toEqual([order.event_id, approval.event_id]);
  });

  it("answers 500 with only the redacted reason when the handler fails, so the trigger retries", async () => {
    const retried = { ...order, event_id: "order-order_e4fw-placed", order_id: "order_e4fw" };
    failing.add(retried.event_id);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const response = await eventarc(retried, "201");
      expect(response.status).toBe(500);
      expect(response.headers.get("x-google-status")).toBe("error");
      const body = await response.text();
      expect(body).toBe("HANDLER_ERROR: provider timeout for <email>");
      expect(JSON.stringify(errors.mock.calls)).not.toContain("buyer@example.com");
    } finally {
      errors.mockRestore();
    }
    failing.delete(retried.event_id);
    expect((await eventarc(retried, "202")).status).toBe(204);
    expect(handled).toContain(retried.event_id);
  });

  it("answers 204 to malformed JSON and records the terminal outcome", async () => {
    const response = await emulatorPush('{"version":1,', "301");
    expect(response.status).toBe(204);
    expect(rejections.records).toEqual([
      expect.objectContaining({ message_id: "301", code: "MALFORMED_JSON" }),
    ]);
  });
});
