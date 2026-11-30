/**
 * Re-queue the notification rows that a release before N1 staged without a
 * recipient (#151).
 *
 * Such a row has no recipient, template or content, so the publisher fails
 * it with `INVALID_ENVELOPE`, and a replay fails it again. The migration
 * removes each unpublished one and moves the reconciliation checkpoint of
 * its kind back to the earlier of the row's creation time and the envelope's
 * `occurred_at`. A catch-up pass can stage a row long after its commit
 * marker, but `occurred_at` is the creation time of the approval or order,
 * which comes before its marker. The next reconciliation pass
 * reads the commit marker again and resolves the business event like a new
 * one: one envelope per recipient, one `unrouted` record, or nothing when
 * the subject is no longer eligible (for example, an approval that was
 * decided since).
 *
 * The statement holds no `?`, so a test can run it through Knex. It lives
 * outside the migration file, because Medusa reads the first export of a
 * migration file as its migration class.
 */
export const REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL = `
with "legacy" as (
  delete from "publication_intent"
  where "kind" in ('approval.requested', 'order.placed')
    and "status" in ('pending', 'failed')
    and "deleted_at" is null
    and "business_event_id" = "event_id"
    and "envelope" -> 'recipient' is null
  returning "kind", "created_at", ("envelope" ->> 'occurred_at')::timestamptz as "occurred_at"
), "earliest" as (
  select "kind", least(min("created_at"), min("occurred_at")) as "created_at"
  from "legacy"
  group by "kind"
)
update "publication_reconciliation_checkpoint" as "checkpoint"
set "reconciled_until" = least("checkpoint"."reconciled_until", "earliest"."created_at"),
    "updated_at" = now()
from "earliest"
where "checkpoint"."source" = "earliest"."kind";
`;
