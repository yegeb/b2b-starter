import { model } from "@medusajs/framework/utils";
import { PUBLICATION_MODULE_KINDS, PUBLICATION_TOPICS } from "../envelopes";
import { PublicationOutboxStatus } from "../outbox-store";

export const PublicationIntentStatus = {
  ...PublicationOutboxStatus,
  /**
   * Terminal routing failure of a notification effect (N1): its recipient
   * rule found no recipient. The row holds no envelope to publish, so no
   * publisher claims it and no replay selects it.
   */
  UNROUTED: "unrouted",
} as const;

export type PublicationIntentStatus =
  (typeof PublicationIntentStatus)[keyof typeof PublicationIntentStatus];

/**
 * One durable publication intent: the envelope that one committed business
 * transition must publish to one topic.
 *
 * The unique index on `event_id` has no `deleted_at` scope, so a business key
 * can be staged once only, also after a soft delete. A new row is `pending`.
 *
 * The worker publisher (E3) claims a due `pending` row for one lease:
 * `claimed_by` names the publisher and `claim_expires_at` ends the lease.
 * Each claim adds one to `attempts` and sets `last_attempt_at`. After the
 * topic acknowledges the message, the publisher sets `published`,
 * `published_at` and `message_id`. After a failed publish it sets
 * `next_attempt_at` from the retry backoff, `last_error` and ends the claim.
 * A publisher that stops leaves its claim, and another publisher claims the
 * row again when the lease ends.
 *
 * The publisher (E4) sets the terminal `failed` status, `failed_at` and the
 * redacted reason in `last_error` when the envelope fails validation, Pub/Sub
 * returns a permanent error or the attempt budget is spent. A `failed` row is
 * never claimed. An operator replay sets it `pending` again.
 *
 * A notification effect has one row for each recipient (N1). Its rows share
 * `business_event_id`, and the store stages them together or not at all. A
 * notification effect with no recipient has one `unrouted` row with the
 * `NO_RECIPIENT` reason in `last_error` and the routing time in
 * `failed_at`. Every other row has `business_event_id` equal to `event_id`.
 */
export const PublicationIntent = model
  .define("publication_intent", {
    id: model.id({ prefix: "pubint" }).primaryKey(),
    event_id: model.text(),
    /** The logical effect that the row belongs to. */
    business_event_id: model.text(),
    topic: model.enum([...PUBLICATION_TOPICS]),
    kind: model.enum([...PUBLICATION_MODULE_KINDS]),
    envelope: model.json(),
    status: model
      .enum(Object.values(PublicationIntentStatus))
      .default(PublicationIntentStatus.PENDING),
    published_at: model.dateTime().nullable(),
    /** The time of the terminal failure or of the routing failure. */
    failed_at: model.dateTime().nullable(),
    /** Publish attempts started, counted when a publisher claims the row. */
    attempts: model.number().default(0),
    /** The earliest time of the next claim. Null means now. */
    next_attempt_at: model.dateTime().nullable(),
    last_attempt_at: model.dateTime().nullable(),
    /** The publisher that holds the current claim. */
    claimed_by: model.text().nullable(),
    /** The end of the current claim. */
    claim_expires_at: model.dateTime().nullable(),
    /** The redacted code and message of the last failed attempt. */
    last_error: model.text().nullable(),
    /** The Pub/Sub message ID of the acknowledged publish. */
    message_id: model.text().nullable(),
  })
  .indexes([
    {
      name: "IDX_publication_intent_event_id_unique",
      on: ["event_id"],
      unique: true,
      where: null,
    },
    {
      name: "IDX_publication_intent_business_event_id",
      on: ["business_event_id"],
      where: null,
    },
    {
      name: "IDX_publication_intent_status",
      on: ["status"],
    },
    {
      name: "IDX_publication_intent_due",
      on: ["status", "next_attempt_at"],
    },
  ]);
