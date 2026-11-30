import { readFileSync } from "node:fs";
import type { Envelope, Topic } from "../src/shared/contract.ts";

/**
 * The versioned transport fixtures in `fixtures/v1` (CMPE 48A task E4). The
 * worker tests in `apps/backend` read the same files.
 */

const read = <T>(name: string): T =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/v1/${name}`, import.meta.url), "utf8")
  ) as T;

export type Contract = {
  version: number;
  max_message_bytes: number;
  kinds: Record<string, Topic>;
  attributes: string[];
  oversize: {
    fixture: string;
    padding_character: string;
    largest_accepted_bytes: number;
    first_rejected_bytes: number;
  };
  notifications: {
    event_id: string;
    routes: Record<string, { recipient_role: string; template_type: string }>;
  };
};

export type NotificationTemplateFixture = {
  type: string;
  version: number;
  kind: string;
  recipient_rule: string;
  recipient_role: string;
  subject: string;
  text: string;
  content_fields: string[];
};

export type ValidFixture = {
  name: string;
  topic: Topic;
  attributes: Record<string, string>;
  envelope: Envelope;
};

export type RejectedFixture = {
  name: string;
  topic: Topic;
  attributes: Record<string, string>;
  envelope?: Record<string, unknown>;
  data_text?: string;
  data_base64?: string;
  code: string;
  must_not_log?: string[];
};

export const contract = read<Contract>("contract.json");

export const messages = read<{
  valid: ValidFixture[];
  rejected: RejectedFixture[];
}>("messages.json");

/** The notification template catalog of task N1, which N2 renders. */
export const notificationTemplates = read<{
  templates: NotificationTemplateFixture[];
}>("notification-templates.json");

export const redactionCases = read<{
  cases: { input: string; expected: string }[];
}>("redaction-cases.json").cases;

export const validFixture = (name: string): ValidFixture => {
  const found = messages.valid.find((entry) => entry.name === name);
  if (!found) throw new Error(`No valid fixture ${name}`);
  return found;
};

/**
 * The order-placed fixture for another order ID, with the business event ID
 * and the per-recipient event ID derived as the worker derives them.
 */
export const orderPlacedFor = (orderId: string): Envelope => {
  const base = validFixture("order-placed").envelope as Envelope & {
    recipient: { id: string };
  };
  const business_event_id = `order-${orderId}-placed`;
  return {
    ...base,
    event_id: `${business_event_id}-to-${base.recipient.id}`,
    business_event_id,
    order_id: orderId,
  } as Envelope;
};

/** The message data of a fixture, as the worker publishes it. */
export const dataOf = (
  fixture: Pick<RejectedFixture, "envelope" | "data_text" | "data_base64">
): Buffer =>
  fixture.envelope
    ? Buffer.from(JSON.stringify(fixture.envelope), "utf8")
    : fixture.data_text !== undefined
      ? Buffer.from(fixture.data_text, "utf8")
      : Buffer.from(fixture.data_base64 ?? "", "base64");

/**
 * The quote fixture with its first line title padded until the message data
 * has `bytes` bytes, as `contract.json` describes.
 */
export const paddedQuoteEnvelope = (bytes: number): Envelope => {
  const base = validFixture(contract.oversize.fixture).envelope as Envelope & {
    snapshot: { lines: { title: string }[] };
  };
  const withTitle = (title: string) => ({
    ...base,
    snapshot: {
      ...base.snapshot,
      lines: [
        { ...base.snapshot.lines[0], title },
        ...base.snapshot.lines.slice(1),
      ],
    },
  });
  const empty = Buffer.byteLength(JSON.stringify(withTitle("")), "utf8");
  const missing = bytes - empty;
  const wide = contract.oversize.padding_character;
  const wideBytes = Buffer.byteLength(wide, "utf8");
  const envelope = withTitle(
    "a".repeat(missing % wideBytes) + wide.repeat(Math.floor(missing / wideBytes))
  );
  if (Buffer.byteLength(JSON.stringify(envelope), "utf8") !== bytes) {
    throw new Error(`The padded quote is not ${bytes} bytes`);
  }
  return envelope as Envelope;
};

/** The attributes that the worker publishes with an envelope. */
export const attributesOf = (envelope: Envelope): Record<string, string> => ({
  event_id: envelope.event_id,
  kind: envelope.kind,
  version: String(envelope.version),
});

/** A CloudEvent in the shape that an Eventarc Pub/Sub trigger delivers. */
export const pubSubCloudEvent = (input: {
  data: Buffer;
  attributes?: Record<string, string>;
  messageId?: string;
  publishTime?: Date;
}) => {
  const publishTime = (input.publishTime ?? new Date()).toISOString();
  const messageId = input.messageId ?? "1";
  return {
    specversion: "1.0",
    id: messageId,
    source: "//pubsub.googleapis.com/projects/e4-local/topics/notifications",
    type: "google.cloud.pubsub.topic.v1.messagePublished",
    time: publishTime,
    data: {
      message: {
        data: input.data.toString("base64"),
        attributes: input.attributes ?? {},
        messageId,
        publishTime,
      },
      subscription: "projects/e4-local/subscriptions/notifications-trigger",
    },
  };
};
