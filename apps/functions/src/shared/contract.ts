/**
 * Version 1 transport contract between the worker publisher and the
 * functions (CMPE 48A tasks E2 to E4).
 *
 * The worker publishes one versioned JSON envelope as the Pub/Sub message
 * data, with the attributes `event_id`, `kind` and `version`. The trigger of
 * each function decodes `data.message.data` from the CloudEvent and checks
 * the envelope here before any handler runs. The fixtures in
 * `fixtures/v1` hold the same contract, and the worker tests check that the
 * publisher sends exactly those messages.
 *
 * This module has no framework dependency, so the notification function
 * (N2) and the quote document function (Q2) can share it.
 *
 * Notification fan-out (task N1). The worker stages one notification
 * envelope for each resolved recipient. Its `event_id` is
 * `<business_event_id>-to-<recipient.id>`. It carries the resolved address in
 * `recipient.email`, the logical recipient in `recipient.role` and
 * `recipient.id`, the template reference and the template content, so the
 * function needs no database. `fixtures/v1/notification-templates.json` holds
 * the template catalog.
 */

export const ENVELOPE_VERSION = 1;

/** The largest accepted message data in bytes: 128 KiB of UTF-8 JSON. */
export const MESSAGE_MAX_BYTES = 128 * 1024;

export const Topic = {
  NOTIFICATIONS: "notifications",
  QUOTE_DOCUMENTS: "quote-documents",
} as const;

export type Topic = (typeof Topic)[keyof typeof Topic];

export const EventKind = {
  APPROVAL_REQUESTED: "approval.requested",
  ORDER_PLACED: "order.placed",
  QUOTE_DOCUMENT_REQUESTED: "quote.document.requested",
} as const;

export type EventKind = (typeof EventKind)[keyof typeof EventKind];

/** The topic that carries each kind. */
export const KIND_TOPICS: Record<EventKind, Topic> = {
  [EventKind.APPROVAL_REQUESTED]: Topic.NOTIFICATIONS,
  [EventKind.ORDER_PLACED]: Topic.NOTIFICATIONS,
  [EventKind.QUOTE_DOCUMENT_REQUESTED]: Topic.QUOTE_DOCUMENTS,
};

type EnvelopeBase<Kind extends EventKind> = {
  version: typeof ENVELOPE_VERSION;
  event_id: string;
  kind: Kind;
  /** The commit time of the business record, as an ISO 8601 UTC string. */
  occurred_at: string;
};

export const RecipientRole = {
  COMPANY_ADMIN: "company_admin",
  BUYER: "buyer",
} as const;

export type RecipientRole = (typeof RecipientRole)[keyof typeof RecipientRole];

export const TemplateType = {
  APPROVAL_REQUEST: "approval_request",
  ORDER_CONFIRMATION: "order_confirmation",
} as const;

export type TemplateType = (typeof TemplateType)[keyof typeof TemplateType];

/** The template version that each notification envelope names. */
export const TEMPLATE_VERSION = 1;

/** The recipient role and the template type of each notification kind. */
export const NOTIFICATION_ROUTES = {
  [EventKind.APPROVAL_REQUESTED]: {
    role: RecipientRole.COMPANY_ADMIN,
    template: TemplateType.APPROVAL_REQUEST,
  },
  [EventKind.ORDER_PLACED]: {
    role: RecipientRole.BUYER,
    template: TemplateType.ORDER_CONFIRMATION,
  },
} as const;

export type NotificationRecipient = {
  /** The opaque recipient ID. It names no customer detail. */
  id: string;
  /** The logical recipient. */
  role: RecipientRole;
  /** The resolved address. Never log it. */
  email: string;
};

type NotificationFields<Content> = {
  /** The logical effect that every recipient of the event shares. */
  business_event_id: string;
  recipient: NotificationRecipient;
  template: { type: TemplateType; version: number };
  /** The template content fields. */
  content: Content;
};

export type ApprovalRequestedEnvelope = EnvelopeBase<
  typeof EventKind.APPROVAL_REQUESTED
> &
  NotificationFields<{
    company_name: string;
    item_count: number;
    total: string;
    currency_code: string;
  }> & {
    approval_id: string;
    cart_id: string;
    company_id: string;
  };

export type OrderPlacedEnvelope = EnvelopeBase<typeof EventKind.ORDER_PLACED> &
  NotificationFields<{
    order_display_id: number;
    item_count: number;
    total: string;
    currency_code: string;
  }> & {
    order_id: string;
    cart_id: string;
  };

export type QuoteDocumentRequestedEnvelope = EnvelopeBase<
  typeof EventKind.QUOTE_DOCUMENT_REQUESTED
> & {
  quote_id: string;
  revision: number;
  /**
   * The frozen, buyer-visible preview of the sent revision. Task Q1 defines
   * its version 1 fields and money rules in
   * docs/project/implementation-plan/05-documents.md. The quote fixture of
   * `fixtures/v1/messages.json` is an example.
   */
  snapshot: Record<string, unknown>;
};

export type Envelope =
  | ApprovalRequestedEnvelope
  | OrderPlacedEnvelope
  | QuoteDocumentRequestedEnvelope;

/** The envelopes that one topic carries. */
export type EnvelopeOf<T extends Topic> = T extends typeof Topic.NOTIFICATIONS
  ? ApprovalRequestedEnvelope | OrderPlacedEnvelope
  : QuoteDocumentRequestedEnvelope;

/** Terminal outcomes of the trigger. Each one acknowledges the delivery. */
export const RejectionCode = {
  /** The CloudEvent has no Pub/Sub message, or its data is not base64. */
  MALFORMED_EVENT: "MALFORMED_EVENT",
  /** The message data is larger than `MESSAGE_MAX_BYTES`. */
  MESSAGE_TOO_LARGE: "MESSAGE_TOO_LARGE",
  /** The data is not UTF-8 JSON. */
  MALFORMED_JSON: "MALFORMED_JSON",
  /** The JSON is not an object, or a field is missing or invalid. */
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  /** The envelope version is not 1. */
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  /** The kind is not a version 1 kind. */
  UNKNOWN_KIND: "UNKNOWN_KIND",
  /** The kind belongs to the other topic. */
  WRONG_TOPIC: "WRONG_TOPIC",
  /** An attribute differs from the envelope. */
  ATTRIBUTE_MISMATCH: "ATTRIBUTE_MISMATCH",
  /** The message is older than the age bound and was not processed. */
  EXPIRED: "EXPIRED",
  /** The handler reported an error that a retry cannot clear. */
  PERMANENT_HANDLER_ERROR: "PERMANENT_HANDLER_ERROR",
} as const;

export type RejectionCode = (typeof RejectionCode)[keyof typeof RejectionCode];

export type Rejection = {
  code: RejectionCode;
  /** Sizes, versions and field names only, never envelope content. */
  detail: string;
};

export type ParseResult<E> =
  | { ok: true; envelope: E }
  | { ok: false; rejection: Rejection };

const ID = /^[A-Za-z0-9_]{1,200}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SAFE_KIND = /^[a-z][a-z0-9_.-]{0,63}$/;
const SAFE_EVENT_ID = /^[A-Za-z0-9_-]{1,256}$/;

/**
 * The event ID when it has the shape of a business event ID, for logs and
 * failure records. Any other text, which could hold customer details, is
 * never logged.
 */
export const safeEventId = (value: unknown): string | undefined =>
  typeof value === "string" && SAFE_EVENT_ID.test(value) ? value : undefined;

const reject = (code: RejectionCode, detail: string) =>
  ({ ok: false, rejection: { code, detail } }) as const;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isTime = (value: unknown) => {
  if (typeof value !== "string") return false;
  const time = new Date(value);
  return !Number.isNaN(time.getTime()) && time.toISOString() === value;
};

const describeVersion = (value: unknown) =>
  Number.isSafeInteger(value)
    ? String(value)
    : value === undefined
      ? "missing"
      : `of type ${value === null ? "null" : typeof value}`;

/** The business event ID that the producer derives from the business fields. */
const derivedBusinessEventId = (envelope: Record<string, unknown>) => {
  switch (envelope.kind) {
    case EventKind.APPROVAL_REQUESTED:
      return `approval-${String(envelope.approval_id)}-requested`;
    case EventKind.ORDER_PLACED:
      return `order-${String(envelope.order_id)}-placed`;
    default:
      return `quote-${String(envelope.quote_id)}-sent-r${String(envelope.revision)}`;
  }
};

/**
 * The event ID that the producer derives: the business event ID, and for a
 * notification also the recipient ID.
 */
const derivedEventId = (envelope: Record<string, unknown>) => {
  const business = derivedBusinessEventId(envelope);
  return envelope.kind === EventKind.QUOTE_DOCUMENT_REQUESTED
    ? business
    : `${business}-to-${String((envelope.recipient as { id?: unknown }).id)}`;
};

/** The notification fields that are missing or invalid. */
const invalidNotificationFields = (
  envelope: Record<string, unknown>,
  kind: keyof typeof NOTIFICATION_ROUTES
): string[] => {
  const route = NOTIFICATION_ROUTES[kind];
  const invalid: string[] = [];
  if (envelope.business_event_id !== derivedBusinessEventId(envelope)) {
    invalid.push("business_event_id");
  }
  const recipient = isPlainObject(envelope.recipient)
    ? envelope.recipient
    : {};
  if (typeof recipient.id !== "string" || !ID.test(recipient.id)) {
    invalid.push("recipient.id");
  }
  if (recipient.role !== route.role) invalid.push("recipient.role");
  if (
    typeof recipient.email !== "string" ||
    recipient.email.length > 254 ||
    !EMAIL.test(recipient.email)
  ) {
    invalid.push("recipient.email");
  }
  const template = isPlainObject(envelope.template) ? envelope.template : {};
  if (
    template.type !== route.template ||
    template.version !== TEMPLATE_VERSION
  ) {
    invalid.push("template");
  }
  if (!isPlainObject(envelope.content)) invalid.push("content");
  return invalid;
};

/** The fields that are missing or invalid for the kind. */
const invalidFields = (envelope: Record<string, unknown>): string[] => {
  const invalid: string[] = [];
  const id = (name: string) => {
    if (typeof envelope[name] !== "string" || !ID.test(envelope[name])) {
      invalid.push(name);
    }
  };
  if (typeof envelope.event_id !== "string") invalid.push("event_id");
  if (!isTime(envelope.occurred_at)) invalid.push("occurred_at");
  switch (envelope.kind) {
    case EventKind.APPROVAL_REQUESTED:
      id("approval_id");
      id("cart_id");
      id("company_id");
      invalid.push(...invalidNotificationFields(envelope, envelope.kind));
      break;
    case EventKind.ORDER_PLACED:
      id("order_id");
      id("cart_id");
      invalid.push(...invalidNotificationFields(envelope, envelope.kind));
      break;
    default:
      id("quote_id");
      if (
        !Number.isSafeInteger(envelope.revision) ||
        (envelope.revision as number) < 1
      ) {
        invalid.push("revision");
      }
      if (!isPlainObject(envelope.snapshot)) invalid.push("snapshot");
  }
  return invalid;
};

const decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Check the message data of one delivery against the version 1 contract.
 *
 * The checks run in this order, so the most basic problem names the
 * rejection: size, UTF-8, JSON, object, version, kind, topic, fields, the
 * derived event ID, and then the attributes. Fields that the contract does
 * not name are allowed. A breaking change needs version 2.
 */
export const parseEnvelope = <T extends Topic>(
  topic: T,
  data: Buffer,
  attributes: Record<string, string> = {}
): ParseResult<EnvelopeOf<T>> => {
  if (data.length > MESSAGE_MAX_BYTES) {
    return reject(
      RejectionCode.MESSAGE_TOO_LARGE,
      `the message data is ${data.length} bytes. The limit is ${MESSAGE_MAX_BYTES} bytes.`
    );
  }
  let text: string;
  try {
    text = decoder.decode(data);
  } catch {
    return reject(RejectionCode.MALFORMED_JSON, "the message data is not UTF-8");
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return reject(
      RejectionCode.MALFORMED_JSON,
      `the message data is not JSON (${data.length} bytes)`
    );
  }
  if (!isPlainObject(value)) {
    return reject(
      RejectionCode.INVALID_ENVELOPE,
      "the message data is not a JSON object"
    );
  }
  if (value.version !== ENVELOPE_VERSION) {
    return reject(
      RejectionCode.UNSUPPORTED_VERSION,
      `the envelope version is ${describeVersion(
        value.version
      )}. This function reads version ${ENVELOPE_VERSION}.`
    );
  }
  const kindTopic = KIND_TOPICS[value.kind as EventKind];
  if (!kindTopic) {
    const kind =
      typeof value.kind === "string" && SAFE_KIND.test(value.kind)
        ? value.kind
        : "<invalid>";
    return reject(
      RejectionCode.UNKNOWN_KIND,
      `the kind ${kind} is not a version 1 kind`
    );
  }
  if (kindTopic !== topic) {
    return reject(
      RejectionCode.WRONG_TOPIC,
      `the kind ${String(value.kind)} belongs to the ${kindTopic} topic, not ${topic}`
    );
  }
  const invalid = invalidFields(value);
  if (invalid.length) {
    return reject(
      RejectionCode.INVALID_ENVELOPE,
      `missing or invalid fields: ${invalid.join(", ")}`
    );
  }
  if (value.event_id !== derivedEventId(value)) {
    return reject(
      RejectionCode.INVALID_ENVELOPE,
      "the event_id is not derived from the business IDs"
    );
  }
  const mismatched = (
    [
      ["event_id", value.event_id],
      ["kind", value.kind],
      ["version", String(value.version)],
    ] as const
  )
    .filter(([name, expected]) => name in attributes && attributes[name] !== expected)
    .map(([name]) => name);
  if (mismatched.length) {
    return reject(
      RejectionCode.ATTRIBUTE_MISMATCH,
      `the attributes ${mismatched.join(", ")} differ from the envelope`
    );
  }
  return { ok: true, envelope: value as EnvelopeOf<T> };
};
