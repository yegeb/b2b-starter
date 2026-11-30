import { model } from "@medusajs/framework/utils";
import {
  PublicationKind,
  PublicationTopic,
} from "../../publication/envelopes";
import { PublicationOutboxStatus } from "../../publication/outbox-store";
import { Quote } from "./quote";

/** The quote statuses from which a merchant can send a quote (task Q1). */
export const QUOTE_SENDABLE_STATUSES = [
  "pending_merchant",
  "customer_rejected",
] as const;

export type QuoteSendableStatus = (typeof QUOTE_SENDABLE_STATUSES)[number];

/**
 * One sent revision of a quote and its publication intent (task Q1).
 *
 * A successful merchant send writes one row in the quote module transaction
 * that also sets the quote status to `pending_customer`. The row is the
 * frozen record of what the merchant sent and the outbox row of the
 * `quote.document.requested` message:
 *
 * - `revision` counts the successful sends of the quote, from 1. A unique
 *   index on `quote_id` and `revision` allows one row per revision.
 * - `snapshot` is the buyer-visible preview that the merchant reviewed, and
 *   `snapshot_hash` is the SHA-256 of its canonical JSON. `edit_version` is
 *   the reviewed edit version of the quote.
 * - `event_id`, `topic`, `kind` and `envelope` are the version 1 intent. The
 *   envelope holds the snapshot, and `occurred_at` is `created_at`.
 * - The remaining columns are the outbox state that the worker publisher
 *   changes, as for `publication_intent` (see `outbox-store.ts`).
 *
 * The unique index on `event_id` has no `deleted_at` scope. A database
 * trigger refuses an update of the frozen columns, so only the outbox state
 * can change after the send.
 */
export const QuoteRevision = model
  .define("quote_revision", {
    id: model.id({ prefix: "qrev" }).primaryKey(),
    revision: model.number(),
    /** The quote status that the send changed to `pending_customer`. */
    from_status: model.enum([...QUOTE_SENDABLE_STATUSES]),
    /** The quote edit version that the merchant reviewed and sent. */
    edit_version: model.number(),
    snapshot: model.json(),
    snapshot_hash: model.text(),
    event_id: model.text(),
    topic: model.enum([PublicationTopic.QUOTE_DOCUMENTS]),
    kind: model.enum([PublicationKind.QUOTE_DOCUMENT_REQUESTED]),
    envelope: model.json(),
    status: model
      .enum(Object.values(PublicationOutboxStatus))
      .default(PublicationOutboxStatus.PENDING),
    published_at: model.dateTime().nullable(),
    failed_at: model.dateTime().nullable(),
    attempts: model.number().default(0),
    next_attempt_at: model.dateTime().nullable(),
    last_attempt_at: model.dateTime().nullable(),
    claimed_by: model.text().nullable(),
    claim_expires_at: model.dateTime().nullable(),
    last_error: model.text().nullable(),
    message_id: model.text().nullable(),
    quote: model.belongsTo(() => Quote, { mappedBy: "revisions" }),
  })
  .indexes([
    {
      name: "IDX_quote_revision_quote_id_revision_unique",
      on: ["quote_id", "revision"],
      unique: true,
      where: null,
    },
    {
      name: "IDX_quote_revision_event_id_unique",
      on: ["event_id"],
      unique: true,
      where: null,
    },
    {
      name: "IDX_quote_revision_due",
      on: ["status", "next_attempt_at"],
    },
  ]);
