import { describe, expect, it } from "vitest";
import { pubSubCloudEvent } from "../../test/fixtures.ts";
import { decodePubSubCloudEvent } from "./cloud-event.ts";
import { MESSAGE_MAX_BYTES } from "./contract.ts";

describe("decodePubSubCloudEvent", () => {
  it("decodes the Eventarc message", () => {
    const publishTime = new Date("2026-11-30T09:00:00.000Z");
    const result = decodePubSubCloudEvent(
      pubSubCloudEvent({
        data: Buffer.from('{"a":1}'),
        attributes: { event_id: "order-order_1-placed" },
        messageId: "123",
        publishTime,
      })
    );
    expect(result).toEqual({
      ok: true,
      delivery: {
        messageId: "123",
        publishTime,
        attributes: { event_id: "order-order_1-placed" },
        data: Buffer.from('{"a":1}'),
      },
    });
  });

  it("decodes the shape that the Functions Framework builds from an emulator push", () => {
    // `legacyPubSubEventMiddleware` and `backgroundEventToCloudEventMiddleware`
    // keep the message under `data.message` and drop `subscription`.
    const result = decodePubSubCloudEvent({
      id: "9",
      time: "2026-11-30T09:00:01.000Z",
      data: {
        message: {
          "@type": "type.googleapis.com/google.pubsub.v1.PubsubMessage",
          data: Buffer.from("{}").toString("base64"),
          attributes: { event_id: "x", ignored: 4 },
          message_id: "9",
          publish_time: "2026-11-30T09:00:00.000Z",
        },
      },
    });
    expect(result).toEqual({
      ok: true,
      delivery: {
        messageId: "9",
        publishTime: new Date("2026-11-30T09:00:00.000Z"),
        attributes: { event_id: "x" },
        data: Buffer.from("{}"),
      },
    });
  });

  it("keeps the delivery attempt of a subscription with a dead-letter policy", () => {
    const event = pubSubCloudEvent({ data: Buffer.from("{}") });
    const result = decodePubSubCloudEvent({
      ...event,
      data: { ...event.data, deliveryAttempt: 3 },
    });
    expect(result.ok && result.delivery.deliveryAttempt).toBe(3);
  });

  it.each([
    [undefined, "the event has no Pub/Sub message"],
    [{ data: {} }, "the event has no Pub/Sub message"],
    [{ data: { message: "x" } }, "the event has no Pub/Sub message"],
    [{ data: { message: { data: 7 } } }, "the message data is not text"],
    [{ data: { message: { data: "a$==" } } }, "the message data is not base64"],
    [{ data: { message: { data: "abc" } } }, "the message data is not base64"],
  ])("rejects %j as a malformed event", (event, detail) => {
    expect(decodePubSubCloudEvent(event)).toEqual(
      expect.objectContaining({
        ok: false,
        rejection: { code: "MALFORMED_EVENT", detail },
      })
    );
  });

  it("checks the size from the base64 length before it decodes", () => {
    const fits = Buffer.alloc(MESSAGE_MAX_BYTES, 0x61).toString("base64");
    const over = Buffer.alloc(MESSAGE_MAX_BYTES + 1, 0x61).toString("base64");
    const accepted = decodePubSubCloudEvent({ data: { message: { data: fits } } });
    expect(accepted.ok && accepted.delivery.data.length).toBe(MESSAGE_MAX_BYTES);
    expect(
      decodePubSubCloudEvent({
        data: { message: { data: over, messageId: "m1" } },
      })
    ).toEqual({
      ok: false,
      rejection: {
        code: "MESSAGE_TOO_LARGE",
        detail: "the message data is 131073 bytes. The limit is 131072 bytes.",
      },
      messageId: "m1",
      attributes: {},
    });
  });

  it("drops a message ID that is not a plain ID", () => {
    const result = decodePubSubCloudEvent({
      data: { message: { data: "", messageId: "buyer@example.com" } },
    });
    expect(result.ok && result.delivery.messageId).toBeUndefined();
  });
});
