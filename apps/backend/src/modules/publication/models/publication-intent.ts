import { model } from "@medusajs/framework/utils";
import { PUBLICATION_MODULE_KINDS, PUBLICATION_TOPICS } from "../envelopes";

export const PublicationIntentStatus = {
  PENDING: "pending",
  PUBLISHED: "published",
} as const;

export type PublicationIntentStatus =
  (typeof PublicationIntentStatus)[keyof typeof PublicationIntentStatus];

/**
 * One durable publication intent: the envelope that one committed business
 * transition must publish to one topic.
 *
 * The unique index on `event_id` has no `deleted_at` scope, so a business key
 * can be staged once only, also after a soft delete. A new row is `pending`.
 * The worker publisher (E3) marks it `published` after the topic
 * acknowledges the message.
 */
export const PublicationIntent = model
  .define("publication_intent", {
    id: model.id({ prefix: "pubint" }).primaryKey(),
    event_id: model.text(),
    topic: model.enum([...PUBLICATION_TOPICS]),
    kind: model.enum([...PUBLICATION_MODULE_KINDS]),
    envelope: model.json(),
    status: model
      .enum(Object.values(PublicationIntentStatus))
      .default(PublicationIntentStatus.PENDING),
    published_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_publication_intent_event_id_unique",
      on: ["event_id"],
      unique: true,
      where: null,
    },
    {
      name: "IDX_publication_intent_status",
      on: ["status"],
    },
  ]);
