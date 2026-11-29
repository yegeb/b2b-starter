import { MedusaError } from "@medusajs/framework/utils";

/**
 * Publication contract, version 1 (CMPE 48A task E2).
 *
 * A publication intent is a durable record that one committed business
 * transition must reach one Pub/Sub topic. Its `event_id` is the business key
 * of that logical effect. It is built only from committed record fields, so
 * every path that stages the same effect builds the same intent, and the
 * intent store keeps one row per `event_id`.
 *
 * | Kind                       | Topic             | Event ID                         |
 * | -------------------------- | ----------------- | -------------------------------- |
 * | `approval.requested`       | `notifications`   | `approval-<approval_id>-requested` |
 * | `order.placed`             | `notifications`   | `order-<order_id>-placed`         |
 * | `quote.document.requested` | `quote-documents` | `quote-<quote_id>-sent-r<revision>` |
 *
 * An approval record exists for one request round, and an order is placed
 * once, so those IDs need no revision. A quote can be sent again after a
 * rejection, so its event ID carries the revision that the send allocates.
 *
 * The envelope is the JSON that the worker publishes as the Pub/Sub message
 * data. It holds business IDs and the commit time only. The notification
 * tasks (N1-N3) resolve recipients and derive one send key per event ID and
 * recipient. Task Q1 freezes the quote snapshot schema.
 */

export const PUBLICATION_ENVELOPE_VERSION = 1 as const;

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

export type ApprovalRequestedEnvelope = EnvelopeBase<
  typeof PublicationKind.APPROVAL_REQUESTED
> & {
  approval_id: string;
  cart_id: string;
};

export type OrderPlacedEnvelope = EnvelopeBase<
  typeof PublicationKind.ORDER_PLACED
> & {
  order_id: string;
  cart_id: string;
};

/**
 * The frozen, buyer-visible preview of one sent revision. Task Q1 defines its
 * fields (currency, lines, amounts, tax, shipping and total) before version 1
 * is frozen.
 */
export type QuoteDocumentSnapshot = Record<string, unknown>;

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

/** One row to stage. The store keeps the first row for each `event_id`. */
export type PublicationIntentInput<
  Envelope extends PublicationEnvelope = PublicationEnvelope
> = {
  event_id: string;
  topic: PublicationTopic;
  kind: Envelope["kind"];
  envelope: Envelope;
};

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

export const quoteDocumentRequestedEventId = (
  quoteId: string,
  revision: number
) =>
  `quote-${requireId("quote_id", quoteId)}-sent-r${requireRevision(revision)}`;

const intent = <Envelope extends PublicationEnvelope>(
  envelope: Envelope
): PublicationIntentInput<Envelope> => ({
  event_id: envelope.event_id,
  topic: PUBLICATION_KIND_TOPICS[envelope.kind],
  kind: envelope.kind,
  envelope,
});

/** The intent for one committed, linked, pending Admin approval. */
export const approvalRequestedIntent = (approval: {
  id: string;
  cart_id: string;
  created_at: Date | string;
}) =>
  intent<ApprovalRequestedEnvelope>({
    version: PUBLICATION_ENVELOPE_VERSION,
    event_id: approvalRequestedEventId(approval.id),
    kind: PublicationKind.APPROVAL_REQUESTED,
    approval_id: approval.id,
    cart_id: requireId("cart_id", approval.cart_id),
    occurred_at: toOccurredAt(approval.created_at),
  });

/** The intent for one order placed from a cart. */
export const orderPlacedIntent = (order: {
  id: string;
  cart_id: string;
  created_at: Date | string;
}) =>
  intent<OrderPlacedEnvelope>({
    version: PUBLICATION_ENVELOPE_VERSION,
    event_id: orderPlacedEventId(order.id),
    kind: PublicationKind.ORDER_PLACED,
    order_id: order.id,
    cart_id: requireId("cart_id", order.cart_id),
    occurred_at: toOccurredAt(order.created_at),
  });

/**
 * The intent for one sent quote revision. Task Q1 writes it in the quote
 * module transaction that stores the revision, the snapshot and the status.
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
