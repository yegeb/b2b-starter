import { MedusaError } from "@medusajs/framework/utils";
import { PublicationFailureCode, failureReason } from "./failures";
import {
  ApprovalRequestContent,
  isNotificationEmail,
  NOTIFICATION_TEMPLATES,
  NotificationKind,
  NotificationRecipient,
  notificationTemplateRef,
  NotificationTemplateRef,
  OrderConfirmationContent,
} from "./notifications";

/**
 * Publication contract, version 1 (CMPE 48A task E2).
 *
 * A publication intent is a durable record that one committed business
 * transition must reach one Pub/Sub topic. Its `event_id` is the business key
 * of that logical effect. It is built only from committed record fields, so
 * every path that stages the same effect builds the same intent, and the
 * intent store keeps one row per `event_id`.
 *
 * | Kind                       | Topic             | Business event ID                   |
 * | -------------------------- | ----------------- | ----------------------------------- |
 * | `approval.requested`       | `notifications`   | `approval-<approval_id>-requested`  |
 * | `order.placed`             | `notifications`   | `order-<order_id>-placed`           |
 * | `quote.document.requested` | `quote-documents` | `quote-<quote_id>-sent-r<revision>` |
 *
 * An approval record exists for one request round, and an order is placed
 * once, so those IDs need no revision. A quote can be sent again after a
 * rejection, so its event ID carries the revision that the send allocates.
 *
 * Notification fan-out (task N1). A notification effect has one envelope for
 * each resolved recipient. Its `event_id` is
 * `<business_event_id>-to-<recipient_id>`, and the envelope also carries the
 * `business_event_id`, the recipient, the template reference and the template
 * content. A notification effect with no recipient has one `unrouted` record
 * instead, whose `event_id` is the business event ID. `notifications.ts`
 * holds the recipient rules and the template catalog. A quote document
 * request has one envelope, and its `event_id` is its business event ID.
 *
 * The envelope is the JSON that the worker publishes as the Pub/Sub message
 * data. A notification envelope holds the recipient's e-mail address, so no
 * log line holds envelope data. N3 derives one send key from each event ID.
 * Task Q1 defines the quote snapshot (`QuoteDocumentSnapshot`). The quote
 * module, not the publication module, stores quote intents.
 *
 * Size cap (task E4). The message data, the UTF-8 JSON of the envelope with
 * the quote snapshot, is at most `PUBLICATION_MESSAGE_MAX_BYTES` (128 KiB).
 * Base64 in the push body makes that at most 174,764 bytes, inside the 512 KB
 * event limit of Eventarc Standard. Every intent builder checks the cap, so
 * the merchant send (Q1) fails before it commits an oversized request. The
 * publisher checks the bytes that it sends again, and the functions check
 * the bytes that they receive.
 */

export const PUBLICATION_ENVELOPE_VERSION = 1 as const;

/** The largest accepted message data in bytes: 128 KiB of UTF-8 JSON. */
export const PUBLICATION_MESSAGE_MAX_BYTES = 128 * 1024;

export const PublicationTopic = {
  NOTIFICATIONS: "notifications",
  QUOTE_DOCUMENTS: "quote-documents",
} as const;

export type PublicationTopic =
  (typeof PublicationTopic)[keyof typeof PublicationTopic];

export const PUBLICATION_TOPICS = Object.values(PublicationTopic);

export const PublicationKind = {
  APPROVAL_REQUESTED: "approval.requested",
  ORDER_PLACED: "order.placed",
  QUOTE_DOCUMENT_REQUESTED: "quote.document.requested",
} as const;

export type PublicationKind =
  (typeof PublicationKind)[keyof typeof PublicationKind];

/** The topic that carries each kind. */
export const PUBLICATION_KIND_TOPICS: Record<
  PublicationKind,
  PublicationTopic
> = {
  [PublicationKind.APPROVAL_REQUESTED]: PublicationTopic.NOTIFICATIONS,
  [PublicationKind.ORDER_PLACED]: PublicationTopic.NOTIFICATIONS,
  [PublicationKind.QUOTE_DOCUMENT_REQUESTED]: PublicationTopic.QUOTE_DOCUMENTS,
};

/** Kinds whose intents the publication module stores. */
export const PUBLICATION_MODULE_KINDS = [
  PublicationKind.APPROVAL_REQUESTED,
  PublicationKind.ORDER_PLACED,
] as const;

export type PublicationModuleKind = (typeof PUBLICATION_MODULE_KINDS)[number];

type EnvelopeBase<Kind extends PublicationKind> = {
  version: typeof PUBLICATION_ENVELOPE_VERSION;
  event_id: string;
  kind: Kind;
  /** Creation time of the committed record, as an ISO 8601 UTC string. */
  occurred_at: string;
};

/** The business fields of an approval request. */
type ApprovalRequestedFields = {
  approval_id: string;
  cart_id: string;
  /** The company that the cart belongs to, or null when it has none. */
  company_id: string | null;
};

/** The business fields of a placed order. */
type OrderPlacedFields = {
  order_id: string;
  cart_id: string;
};

/** One envelope for each recipient of one notification effect (N1). */
type NotificationEnvelope<
  Kind extends NotificationKind,
  Fields,
  Content
> = EnvelopeBase<Kind> & {
  /** The ID of the logical effect that every recipient shares. */
  business_event_id: string;
} & Fields & {
    recipient: NotificationRecipient;
    template: NotificationTemplateRef;
    content: Content;
  };

export type ApprovalRequestedEnvelope = NotificationEnvelope<
  typeof PublicationKind.APPROVAL_REQUESTED,
  ApprovalRequestedFields & { company_id: string },
  ApprovalRequestContent
>;

export type OrderPlacedEnvelope = NotificationEnvelope<
  typeof PublicationKind.ORDER_PLACED,
  OrderPlacedFields,
  OrderConfirmationContent
>;

/**
 * The stored record of a notification effect with no recipient. It is never
 * published, so it carries no recipient, template or content. Its event ID is
 * the business event ID.
 */
export type UnroutedNotificationRecord =
  | (EnvelopeBase<typeof PublicationKind.APPROVAL_REQUESTED> & {
      business_event_id: string;
    } & ApprovalRequestedFields)
  | (EnvelopeBase<typeof PublicationKind.ORDER_PLACED> & {
      business_event_id: string;
    } & OrderPlacedFields);

/**
 * An exact decimal number as a string in plain notation, for example `"24"`,
 * `"19.99"` or `"14.9925"`. It is the value that Medusa stores and computes,
 * without rounding. A money amount is in the major units of the snapshot
 * currency, so `"24"` is 24.00 EUR. A renderer rounds for display.
 */
export type QuoteDocumentDecimal = string;

/** One tax line of a quote line or a shipping method. */
export type QuoteDocumentTaxLine = {
  code: string | null;
  description: string | null;
  /** The rate in percent, for example `"25"`. */
  rate: QuoteDocumentDecimal;
  /** The tax amount of this line. */
  total: QuoteDocumentDecimal;
};

/** One discount adjustment of a quote line or a shipping method. */
export type QuoteDocumentAdjustment = {
  code: string | null;
  description: string | null;
  amount: QuoteDocumentDecimal;
};

/** One line of the reviewed draft order, as the buyer sees it. */
export type QuoteDocumentLine = {
  line_id: string;
  title: string;
  subtitle: string | null;
  product_title: string | null;
  variant_title: string | null;
  variant_sku: string | null;
  quantity: QuoteDocumentDecimal;
  unit_price: QuoteDocumentDecimal;
  is_tax_inclusive: boolean;
  subtotal: QuoteDocumentDecimal;
  discount_total: QuoteDocumentDecimal;
  tax_total: QuoteDocumentDecimal;
  total: QuoteDocumentDecimal;
  tax_lines: QuoteDocumentTaxLine[];
  adjustments: QuoteDocumentAdjustment[];
};

/** One shipping method of the reviewed draft order. */
export type QuoteDocumentShippingMethod = {
  shipping_method_id: string;
  name: string;
  amount: QuoteDocumentDecimal;
  is_tax_inclusive: boolean;
  subtotal: QuoteDocumentDecimal;
  discount_total: QuoteDocumentDecimal;
  tax_total: QuoteDocumentDecimal;
  total: QuoteDocumentDecimal;
  tax_lines: QuoteDocumentTaxLine[];
  adjustments: QuoteDocumentAdjustment[];
};

/** The order totals of the reviewed draft order. `total` is authoritative. */
export type QuoteDocumentTotals = {
  item_subtotal: QuoteDocumentDecimal;
  item_tax_total: QuoteDocumentDecimal;
  item_total: QuoteDocumentDecimal;
  shipping_subtotal: QuoteDocumentDecimal;
  shipping_tax_total: QuoteDocumentDecimal;
  shipping_total: QuoteDocumentDecimal;
  discount_total: QuoteDocumentDecimal;
  credit_line_total: QuoteDocumentDecimal;
  subtotal: QuoteDocumentDecimal;
  tax_total: QuoteDocumentDecimal;
  total: QuoteDocumentDecimal;
};

/**
 * The frozen, buyer-visible preview of one sent revision (task Q1).
 *
 * The merchant send builds it from the same order change preview that the
 * merchant reviewed, and the currency and display ID of the quote's draft
 * order. It holds no customer details, internal notes or metadata. Lines are
 * sorted by `line_id` and shipping methods by `shipping_method_id`, so the
 * same draft always gives the same snapshot. A line that the merchant set to
 * quantity 0 stays in the snapshot with quantity `"0"`.
 */
export type QuoteDocumentSnapshot = {
  /** The ISO 4217 code of the draft order currency, in lower case. */
  currency_code: string;
  /** The draft order number that the buyer sees as the quote number. */
  display_id: number;
  lines: QuoteDocumentLine[];
  shipping_methods: QuoteDocumentShippingMethod[];
  totals: QuoteDocumentTotals;
};

export type QuoteDocumentRequestedEnvelope = EnvelopeBase<
  typeof PublicationKind.QUOTE_DOCUMENT_REQUESTED
> & {
  quote_id: string;
  revision: number;
  snapshot: QuoteDocumentSnapshot;
};

export type PublicationEnvelope =
  | ApprovalRequestedEnvelope
  | OrderPlacedEnvelope
  | QuoteDocumentRequestedEnvelope;

/**
 * One row to stage. The store decides each business event once: the first
 * call stages all of its rows, and a later call for the same
 * `business_event_id` stages nothing.
 */
export type PublicationIntentInput<
  Envelope extends PublicationEnvelope = PublicationEnvelope
> = {
  event_id: string;
  /** Equal to `event_id`, except for a notification envelope. */
  business_event_id: string;
  topic: PublicationTopic;
  kind: Envelope["kind"];
  envelope: Envelope;
};

/**
 * The routing failure of one notification effect: its recipient rule found
 * no recipient. The store keeps it with the terminal `unrouted` status and
 * the redacted reason, and no publisher reads it.
 */
export type UnroutedNotificationInput = {
  event_id: string;
  business_event_id: string;
  topic: typeof PublicationTopic.NOTIFICATIONS;
  kind: NotificationKind;
  envelope: UnroutedNotificationRecord;
  /** `NO_RECIPIENT: <detail>`. The detail names no customer detail. */
  unrouted_reason: string;
};

export type PublicationStageInput =
  | PublicationIntentInput
  | UnroutedNotificationInput;

export const isUnroutedNotificationInput = (
  input: PublicationStageInput
): input is UnroutedNotificationInput => "unrouted_reason" in input;

const requireId = (name: string, value: unknown): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_]+$/.test(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} must be a non-empty ID of letters, digits and underscores`
    );
  }
  return value;
};

const requireRevision = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "revision must be a positive integer"
    );
  }
  return value as number;
};

const toOccurredAt = (value: Date | string): string => {
  const time = new Date(value);
  if (Number.isNaN(time.getTime())) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "occurred_at must be a valid time"
    );
  }
  return time.toISOString();
};

export const approvalRequestedEventId = (approvalId: string) =>
  `approval-${requireId("approval_id", approvalId)}-requested`;

export const orderPlacedEventId = (orderId: string) =>
  `order-${requireId("order_id", orderId)}-placed`;

/** The event ID of one recipient's envelope of one notification effect. */
export const notificationRecipientEventId = (
  businessEventId: string,
  recipientId: string
) => `${businessEventId}-to-${requireId("recipient_id", recipientId)}`;

export const quoteDocumentRequestedEventId = (
  quoteId: string,
  revision: number
) =>
  `quote-${requireId("quote_id", quoteId)}-sent-r${requireRevision(revision)}`;

export type PublicationEnvelopeSize = {
  /** UTF-8 bytes of the envelope JSON, which is the message data. */
  bytes: number;
  limit: typeof PUBLICATION_MESSAGE_MAX_BYTES;
  fits: boolean;
};

/** The message data size of one envelope against the 128 KiB cap. */
export const measurePublicationEnvelope = (
  envelope: PublicationEnvelope
): PublicationEnvelopeSize => {
  const bytes = Buffer.byteLength(JSON.stringify(envelope), "utf8");
  return {
    bytes,
    limit: PUBLICATION_MESSAGE_MAX_BYTES,
    fits: bytes <= PUBLICATION_MESSAGE_MAX_BYTES,
  };
};

/**
 * Throw `INVALID_DATA` when the envelope is larger than the cap. The merchant
 * send (Q1) calls this, through `quoteDocumentRequestedIntent`, before its
 * transaction commits, so an oversized revision is never sent.
 */
export const assertPublicationEnvelopeFits = (
  envelope: PublicationEnvelope
): PublicationEnvelopeSize => {
  const size = measurePublicationEnvelope(envelope);
  if (!size.fits) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `The ${envelope.kind} message is ${size.bytes} bytes. The limit is ${size.limit} bytes.`
    );
  }
  return size;
};

export type PublicationEnvelopeProblem = {
  code: PublicationFailureCode;
  /** `<CODE>: <detail>`. The detail holds no envelope content. */
  reason: string;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_]+$/.test(value);

/**
 * Why a notification envelope breaks the N1 fields, naming fields only, or
 * undefined when it meets them or is not a notification. A row that an older
 * release staged without a recipient fails here, so the publisher never sends
 * a message that the function would reject.
 */
const notificationEnvelopeProblem = (
  envelope: Partial<PublicationEnvelope>
): string | undefined => {
  const template =
    NOTIFICATION_TEMPLATES[envelope.kind as NotificationKind] ?? undefined;
  if (!template) {
    return undefined;
  }
  const fields = envelope as Record<string, unknown>;
  const businessEventId =
    envelope.kind === PublicationKind.APPROVAL_REQUESTED
      ? isId(fields.approval_id) && `approval-${fields.approval_id}-requested`
      : isId(fields.order_id) && `order-${fields.order_id}-placed`;
  const recipient = isPlainObject(fields.recipient)
    ? fields.recipient
    : undefined;
  const ref = isPlainObject(fields.template) ? fields.template : undefined;
  const invalid = [
    !businessEventId || fields.business_event_id !== businessEventId
      ? "business_event_id"
      : undefined,
    !isId(recipient?.id) ? "recipient.id" : undefined,
    recipient?.role !== template.recipient_role ? "recipient.role" : undefined,
    !isNotificationEmail(recipient?.email) ? "recipient.email" : undefined,
    // An envelope keeps the template version that it was staged with, so a
    // row staged before a template change still publishes.
    ref?.type !== template.type ||
    !Number.isSafeInteger(ref?.version) ||
    (ref!.version as number) < 1
      ? "template"
      : undefined,
    !isPlainObject(fields.content) ? "content" : undefined,
  ].filter(Boolean);
  if (invalid.length) {
    return `the notification envelope has missing or invalid fields: ${invalid.join(
      ", "
    )}`;
  }
  if (envelope.event_id !== `${businessEventId}-to-${recipient!.id}`) {
    return "the notification event_id is not derived from the business event ID and the recipient ID";
  }
  return undefined;
};

const problem = (
  code: PublicationFailureCode,
  detail: string
): PublicationEnvelopeProblem => ({ code, reason: failureReason(code, detail) });

const describeValue = (value: unknown) =>
  Number.isSafeInteger(value)
    ? String(value)
    : value === undefined
    ? "missing"
    : `of type ${value === null ? "null" : typeof value}`;

/**
 * Why one stored row must not be published, or undefined when it can be. The
 * publisher calls this for each claimed row with the exact message data, so
 * a row that an older or a newer release staged, or that another store (Q1)
 * holds, still meets the version 1 contract and the size cap.
 */
export const publicationEnvelopeProblem = (
  row: { event_id: string; topic: string; kind: string; envelope: unknown },
  data: Buffer
): PublicationEnvelopeProblem | undefined => {
  const envelope = row.envelope as Partial<PublicationEnvelope> | null;
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) {
    return problem(
      PublicationFailureCode.INVALID_ENVELOPE,
      "the envelope is not a JSON object"
    );
  }
  if (envelope.version !== PUBLICATION_ENVELOPE_VERSION) {
    return problem(
      PublicationFailureCode.UNSUPPORTED_VERSION,
      `the envelope version is ${describeValue(
        envelope.version
      )}. This publisher sends version ${PUBLICATION_ENVELOPE_VERSION}.`
    );
  }
  const topic = PUBLICATION_KIND_TOPICS[envelope.kind as PublicationKind];
  if (!topic) {
    return problem(
      PublicationFailureCode.UNKNOWN_KIND,
      "the envelope kind has no topic"
    );
  }
  if (
    envelope.kind !== row.kind ||
    envelope.event_id !== row.event_id ||
    topic !== row.topic
  ) {
    return problem(
      PublicationFailureCode.INVALID_ENVELOPE,
      "the envelope event ID, kind or topic differs from its row"
    );
  }
  const notification = notificationEnvelopeProblem(envelope);
  if (notification) {
    return problem(PublicationFailureCode.INVALID_ENVELOPE, notification);
  }
  if (data.length > PUBLICATION_MESSAGE_MAX_BYTES) {
    return problem(
      PublicationFailureCode.MESSAGE_TOO_LARGE,
      `the message data is ${data.length} bytes. The limit is ${PUBLICATION_MESSAGE_MAX_BYTES} bytes.`
    );
  }
  return undefined;
};

const intent = <Envelope extends PublicationEnvelope>(
  envelope: Envelope
): PublicationIntentInput<Envelope> => {
  assertPublicationEnvelopeFits(envelope);
  return {
    event_id: envelope.event_id,
    business_event_id:
      "business_event_id" in envelope
        ? envelope.business_event_id
        : envelope.event_id,
    topic: PUBLICATION_KIND_TOPICS[envelope.kind],
    kind: envelope.kind,
    envelope,
  };
};

const requireRecipient = (
  kind: NotificationKind,
  recipient: { id: string; email: string }
): NotificationRecipient => {
  if (!isNotificationEmail(recipient?.email)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "recipient email must be a deliverable e-mail address"
    );
  }
  return {
    id: requireId("recipient_id", recipient.id),
    role: NOTIFICATION_TEMPLATES[kind].recipient_role,
    email: recipient.email,
  };
};

const unrouted = (
  envelope: UnroutedNotificationRecord,
  detail: string
): UnroutedNotificationInput => ({
  event_id: envelope.event_id,
  business_event_id: envelope.business_event_id,
  topic: PublicationTopic.NOTIFICATIONS,
  kind: envelope.kind,
  envelope,
  unrouted_reason: failureReason(PublicationFailureCode.NO_RECIPIENT, detail),
});

/** The committed approval of an approval request. */
export type ApprovalRequestedSubject = {
  id: string;
  cart_id: string;
  company_id: string | null;
  created_at: Date | string;
};

const approvalFields = (approval: ApprovalRequestedSubject) => ({
  version: PUBLICATION_ENVELOPE_VERSION,
  event_id: approvalRequestedEventId(approval.id),
  kind: PublicationKind.APPROVAL_REQUESTED,
  business_event_id: approvalRequestedEventId(approval.id),
  approval_id: approval.id,
  cart_id: requireId("cart_id", approval.cart_id),
  company_id:
    approval.company_id === null
      ? null
      : requireId("company_id", approval.company_id),
});

/**
 * The intents of one committed, linked, pending Admin approval: one envelope
 * for each company admin, or one `unrouted` record with `unroutedDetail` when
 * `recipients` is empty.
 */
export const approvalRequestedIntents = (input: {
  approval: ApprovalRequestedSubject;
  recipients: { id: string; email: string }[];
  /** Required when `recipients` is not empty. */
  content?: ApprovalRequestContent;
  unroutedDetail: string;
}): PublicationStageInput[] => {
  const { approval } = input;
  const business = approvalFields(approval);
  const occurred_at = toOccurredAt(approval.created_at);
  if (!input.recipients.length) {
    const { event_id, kind, business_event_id, approval_id, cart_id } =
      business;
    return [
      unrouted(
        {
          version: PUBLICATION_ENVELOPE_VERSION,
          event_id,
          kind,
          business_event_id,
          approval_id,
          cart_id,
          company_id: business.company_id,
          occurred_at,
        },
        input.unroutedDetail
      ),
    ];
  }
  const companyId = requireId("company_id", business.company_id);
  const content = input.content;
  if (!content) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "An approval request with recipients needs its template content"
    );
  }
  return input.recipients.map((candidate) => {
    const recipient = requireRecipient(
      PublicationKind.APPROVAL_REQUESTED,
      candidate
    );
    return intent<ApprovalRequestedEnvelope>({
      version: PUBLICATION_ENVELOPE_VERSION,
      event_id: notificationRecipientEventId(
        business.business_event_id,
        recipient.id
      ),
      kind: PublicationKind.APPROVAL_REQUESTED,
      business_event_id: business.business_event_id,
      approval_id: business.approval_id,
      cart_id: business.cart_id,
      company_id: companyId,
      recipient,
      template: notificationTemplateRef(PublicationKind.APPROVAL_REQUESTED),
      content,
      occurred_at,
    });
  });
};

/** The committed order of a placed order. */
export type OrderPlacedSubject = {
  id: string;
  cart_id: string;
  created_at: Date | string;
};

/**
 * The intents of one order placed from a cart: one envelope for the buyer,
 * or one `unrouted` record with `unroutedDetail` when `buyer` is null.
 */
export const orderPlacedIntents = (input: {
  order: OrderPlacedSubject;
  buyer: { id: string; email: string } | null;
  content: OrderConfirmationContent;
  unroutedDetail: string;
}): PublicationStageInput[] => {
  const { order } = input;
  const business_event_id = orderPlacedEventId(order.id);
  const cart_id = requireId("cart_id", order.cart_id);
  const occurred_at = toOccurredAt(order.created_at);
  if (!input.buyer) {
    return [
      unrouted(
        {
          version: PUBLICATION_ENVELOPE_VERSION,
          event_id: business_event_id,
          kind: PublicationKind.ORDER_PLACED,
          business_event_id,
          order_id: order.id,
          cart_id,
          occurred_at,
        },
        input.unroutedDetail
      ),
    ];
  }
  const recipient = requireRecipient(PublicationKind.ORDER_PLACED, input.buyer);
  return [
    intent<OrderPlacedEnvelope>({
      version: PUBLICATION_ENVELOPE_VERSION,
      event_id: notificationRecipientEventId(business_event_id, recipient.id),
      kind: PublicationKind.ORDER_PLACED,
      business_event_id,
      order_id: order.id,
      cart_id,
      recipient,
      template: notificationTemplateRef(PublicationKind.ORDER_PLACED),
      content: input.content,
      occurred_at,
    }),
  ];
};

/**
 * The intent for one sent quote revision. The quote module (task Q1) builds
 * it in the transaction that stores the revision, the snapshot and the status,
 * before any of those writes. It throws `INVALID_DATA` when the message is
 * larger than 128 KiB.
 */
export const quoteDocumentRequestedIntent = (sent: {
  quote_id: string;
  revision: number;
  snapshot: QuoteDocumentSnapshot;
  sent_at: Date | string;
}) =>
  intent<QuoteDocumentRequestedEnvelope>({
    version: PUBLICATION_ENVELOPE_VERSION,
    event_id: quoteDocumentRequestedEventId(sent.quote_id, sent.revision),
    kind: PublicationKind.QUOTE_DOCUMENT_REQUESTED,
    quote_id: sent.quote_id,
    revision: sent.revision,
    snapshot: sent.snapshot,
    occurred_at: toOccurredAt(sent.sent_at),
  });
