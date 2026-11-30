import { MESSAGE_MAX_BYTES, RejectionCode, type Rejection } from "./contract.ts";

/**
 * Decoding of the CloudEvent that a Pub/Sub trigger delivers (CMPE 48A task
 * E4).
 *
 * Eventarc sends a `google.cloud.pubsub.topic.v1.messagePublished` event
 * whose data is the Pub/Sub push body: `{ message: { data, attributes,
 * messageId, publishTime }, subscription }`. The Functions Framework turns a
 * raw push request from the Pub/Sub emulator into the same shape, without
 * `subscription`. The message data is base64.
 */

/** One Pub/Sub message of one delivery. */
export type PubSubDelivery = {
  /** The Pub/Sub message ID, when it is a plain ID. */
  messageId?: string;
  publishTime?: Date;
  attributes: Record<string, string>;
  /** The decoded message data. */
  data: Buffer;
  /** Present only when the subscription has a dead-letter policy. */
  deliveryAttempt?: number;
};

export type DecodeResult =
  | { ok: true; delivery: PubSubDelivery }
  | {
      ok: false;
      rejection: Rejection;
      messageId?: string;
      attributes: Record<string, string>;
    };

const SAFE_MESSAGE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringAttributes = (value: unknown): Record<string, string> =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      )
    : {};

const timeOf = (...values: unknown[]): Date | undefined => {
  for (const value of values) {
    if (typeof value === "string") {
      const time = new Date(value);
      if (!Number.isNaN(time.getTime())) return time;
    }
  }
  return undefined;
};

/** The byte length of base64 text that has a valid length. */
const decodedLength = (encoded: string) =>
  (encoded.length / 4) * 3 - (encoded.match(/=*$/)?.[0].length ?? 0);

/**
 * Decode `data.message.data` from a Pub/Sub CloudEvent. The size check runs
 * on the base64 length before any bytes are decoded.
 */
export const decodePubSubCloudEvent = (event: unknown): DecodeResult => {
  const body = isObject(event) ? event.data : undefined;
  const message = isObject(body) ? body.message : undefined;
  const fallbackId = isObject(event) ? event.id : undefined;
  if (!isObject(message)) {
    return {
      ok: false,
      rejection: {
        code: RejectionCode.MALFORMED_EVENT,
        detail: "the event has no Pub/Sub message",
      },
      messageId:
        typeof fallbackId === "string" && SAFE_MESSAGE_ID.test(fallbackId)
          ? fallbackId
          : undefined,
      attributes: {},
    };
  }
  const rawId = message.messageId ?? message.message_id ?? fallbackId;
  const messageId =
    typeof rawId === "string" && SAFE_MESSAGE_ID.test(rawId) ? rawId : undefined;
  const attributes = stringAttributes(message.attributes);
  const fail = (code: RejectionCode, detail: string): DecodeResult => ({
    ok: false,
    rejection: { code, detail },
    messageId,
    attributes,
  });

  const encoded = message.data ?? "";
  if (typeof encoded !== "string") {
    return fail(RejectionCode.MALFORMED_EVENT, "the message data is not text");
  }
  if (encoded.length % 4 !== 0 || !BASE64.test(encoded)) {
    return fail(RejectionCode.MALFORMED_EVENT, "the message data is not base64");
  }
  const bytes = decodedLength(encoded);
  if (bytes > MESSAGE_MAX_BYTES) {
    return fail(
      RejectionCode.MESSAGE_TOO_LARGE,
      `the message data is ${bytes} bytes. The limit is ${MESSAGE_MAX_BYTES} bytes.`
    );
  }
  const attempt = isObject(body) ? body.deliveryAttempt : undefined;
  return {
    ok: true,
    delivery: {
      messageId,
      publishTime: timeOf(
        message.publishTime,
        message.publish_time,
        isObject(event) ? event.time : undefined
      ),
      attributes,
      data: Buffer.from(encoded, "base64"),
      ...(Number.isSafeInteger(attempt) && (attempt as number) > 0
        ? { deliveryAttempt: attempt as number }
        : {}),
    },
  };
};
