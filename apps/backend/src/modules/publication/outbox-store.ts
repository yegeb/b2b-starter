import type { EntityManager } from "@medusajs/framework/mikro-orm/knex";
import { MedusaError } from "@medusajs/framework/utils";
import type {
  PublicationEnvelope,
  PublicationKind,
  PublicationTopic,
} from "./envelopes";

/**
 * Publication outbox statements (CMPE 48A tasks E3, E4 and Q1).
 *
 * Two modules keep publication intents in their own tables:
 *
 * | Table                | Module      | Kinds                                  |
 * | -------------------- | ----------- | -------------------------------------- |
 * | `publication_intent` | publication | `approval.requested`, `order.placed`   |
 * | `quote_revision`     | quote       | `quote.document.requested`             |
 *
 * Both tables have the same outbox columns: `event_id`, `topic`, `kind`,
 * `envelope`, `status`, `attempts`, `next_attempt_at`, `last_attempt_at`,
 * `claimed_by`, `claim_expires_at`, `last_error`, `message_id`,
 * `published_at`, `failed_at`, `created_at`, `updated_at` and `deleted_at`.
 * Each module runs these statements in its own transaction on its own
 * table, so the worker publisher (`publisher.ts`) treats both stores alike.
 */

/** The status values of an outbox row. */
export const PublicationOutboxStatus = {
  PENDING: "pending",
  PUBLISHED: "published",
  /** Terminal: no publisher claims the row again until an operator replays it. */
  FAILED: "failed",
} as const;

export type PublicationOutboxStatus =
  (typeof PublicationOutboxStatus)[keyof typeof PublicationOutboxStatus];

export const PUBLICATION_OUTBOX_TABLES = [
  "publication_intent",
  "quote_revision",
] as const;

export type PublicationOutboxTable = (typeof PUBLICATION_OUTBOX_TABLES)[number];

type Executor = Pick<EntityManager, "execute">;

/** One row that a publisher claimed for one lease. */
export type ClaimedPublicationIntent = {
  id: string;
  event_id: string;
  topic: PublicationTopic;
  kind: PublicationKind;
  envelope: PublicationEnvelope;
  /** Attempts so far, including the attempt of this claim. */
  attempts: number;
  claimed_by: string;
  claim_expires_at: Date;
};

export type ClaimPublicationIntentsInput = {
  /** The publisher that takes the claim. */
  owner: string;
  limit: number;
  leaseMs: number;
};

export type ReplayPublicationIntentsInput = {
  /** The rows to replay. Required unless `allFailed` is set. */
  eventIds?: string[];
  /** Replay every `failed` row. */
  allFailed?: boolean;
  /**
   * Replay `published` rows too. The topic gets the envelope again with the
   * same event ID, and a consumer that has a receipt for it drops it.
   */
  includePublished?: boolean;
};

export type ReplayedPublicationIntent = {
  id: string;
  event_id: string;
  previous_status: "failed" | "published";
  previous_attempts: number;
  previous_error: string | null;
  previous_message_id: string | null;
};

export type ReplayedPublicationIntents = {
  replayed: ReplayedPublicationIntent[];
  /** Requested event IDs with no row in a replayable status. */
  skipped: string[];
};

const requireTable = (table: PublicationOutboxTable) => {
  if (!PUBLICATION_OUTBOX_TABLES.includes(table)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_ARGUMENT,
      `${String(table)} is not a publication outbox table`
    );
  }
  // The name comes from the fixed list above, never from a request.
  return `"${table}"`;
};

const positiveInteger = (name: string, value: number) => {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} must be a positive integer`
    );
  }
  return value;
};

const nonNegativeInteger = (name: string, value: number) => {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} must be a non-negative integer`
    );
  }
  return value;
};

const requireOwner = (owner: string) => {
  if (typeof owner !== "string" || !owner.trim()) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A publisher owner is required"
    );
  }
  return owner;
};

/**
 * Claim up to `limit` due `pending` rows for `owner`, oldest first, and
 * count one attempt on each. A row is due when its retry time has passed
 * and no live claim holds it. A stopped publisher keeps its claim until the
 * lease ends, and then any publisher can claim the row again.
 *
 * `FOR UPDATE SKIP LOCKED` lets concurrent claims take disjoint rows, so two
 * publishers never hold one row in one claim cycle. All times are database
 * times, so the clocks of the workers do not matter.
 */
export const claimOutboxRows = async (
  manager: Executor,
  table: PublicationOutboxTable,
  input: ClaimPublicationIntentsInput
): Promise<ClaimedPublicationIntent[]> => {
  const name = requireTable(table);
  const owner = requireOwner(input.owner);
  const limit = positiveInteger("limit", input.limit);
  const leaseMs = positiveInteger("leaseMs", input.leaseMs);
  const rows: (Omit<ClaimedPublicationIntent, "claim_expires_at"> & {
    claim_expires_at: Date | string;
    created_at: Date | string;
  })[] = await manager.execute(
    `WITH due AS (
       SELECT "id" FROM ${name}
       WHERE "status" = 'pending'
         AND "deleted_at" IS NULL
         AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= now())
         AND ("claim_expires_at" IS NULL OR "claim_expires_at" <= now())
       ORDER BY "created_at", "id"
       LIMIT ?
       FOR UPDATE SKIP LOCKED
     )
     UPDATE ${name} AS intent SET
       "claimed_by" = ?,
       "claim_expires_at" = now() + ? * interval '1 millisecond',
       "attempts" = intent."attempts" + 1,
       "last_attempt_at" = now(),
       "updated_at" = now()
     FROM due
     WHERE intent."id" = due."id"
     RETURNING intent."id", intent."event_id", intent."topic", intent."kind",
       intent."envelope", intent."attempts", intent."claimed_by",
       intent."claim_expires_at", intent."created_at"`,
    [limit, owner, leaseMs]
  );
  return rows
    .sort(
      (a, b) =>
        new Date(a.created_at).getTime() - new Date(b.created_at).getTime() ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    )
    .map(({ created_at: _createdAt, ...row }) => ({
      ...row,
      claim_expires_at: new Date(row.claim_expires_at),
    }));
};

/**
 * Mark one row `published` after the topic acknowledged its message. Any
 * publisher can mark a `pending` row, also after its own lease ended,
 * because the message exists. A row that is already `published` is left
 * unchanged and the function returns false.
 */
export const markOutboxRowPublished = async (
  manager: Executor,
  table: PublicationOutboxTable,
  id: string,
  messageId: string
): Promise<boolean> => {
  const rows: { id: string }[] = await manager.execute(
    `UPDATE ${requireTable(table)} SET
       "status" = 'published',
       "published_at" = now(),
       "message_id" = ?,
       "claimed_by" = NULL,
       "claim_expires_at" = NULL,
       "next_attempt_at" = NULL,
       "updated_at" = now()
     WHERE "id" = ? AND "status" = 'pending'
     RETURNING "id"`,
    [messageId, id]
  );
  return rows.length === 1;
};

/**
 * End the claim of `owner` on one `pending` row after a failed publish and
 * make the row due again after `delayMs`. A claim that another publisher
 * took after the lease ended is left unchanged and the function returns
 * false.
 */
export const scheduleOutboxRowRetry = async (
  manager: Executor,
  table: PublicationOutboxTable,
  id: string,
  input: { owner: string; delayMs: number; error: string }
): Promise<boolean> => {
  const owner = requireOwner(input.owner);
  const delayMs = nonNegativeInteger("delayMs", input.delayMs);
  const rows: { id: string }[] = await manager.execute(
    `UPDATE ${requireTable(table)} SET
       "next_attempt_at" = now() + ? * interval '1 millisecond',
       "last_error" = ?,
       "claimed_by" = NULL,
       "claim_expires_at" = NULL,
       "updated_at" = now()
     WHERE "id" = ? AND "status" = 'pending' AND "claimed_by" = ?
     RETURNING "id"`,
    [delayMs, input.error, id, owner]
  );
  return rows.length === 1;
};

/**
 * End the claim of `owner` on one `pending` row and set the terminal
 * `failed` status with the redacted `reason`. No publisher claims the row
 * again until an operator replays it. A claim that another publisher took
 * after the lease ended is left unchanged and the function returns false.
 */
export const failOutboxRow = async (
  manager: Executor,
  table: PublicationOutboxTable,
  id: string,
  input: { owner: string; reason: string }
): Promise<boolean> => {
  const owner = requireOwner(input.owner);
  if (typeof input.reason !== "string" || !input.reason.trim()) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A failure reason is required"
    );
  }
  const rows: { id: string }[] = await manager.execute(
    `UPDATE ${requireTable(table)} SET
       "status" = 'failed',
       "failed_at" = now(),
       "last_error" = ?,
       "next_attempt_at" = NULL,
       "claimed_by" = NULL,
       "claim_expires_at" = NULL,
       "updated_at" = now()
     WHERE "id" = ? AND "status" = 'pending' AND "claimed_by" = ?
     RETURNING "id"`,
    [input.reason, id, owner]
  );
  return rows.length === 1;
};

/**
 * Operator replay: set the selected `failed` rows, and with
 * `includePublished` also `published` rows, back to `pending` with a new
 * attempt budget. The publisher then sends each envelope again with the
 * same event ID. The previous status, attempts, error and message ID of
 * each row are returned for the replay record. `last_error` keeps the
 * reason until the next attempt. Pending rows are never changed.
 */
export const replayOutboxRows = async (
  manager: Executor,
  table: PublicationOutboxTable,
  input: ReplayPublicationIntentsInput
): Promise<ReplayedPublicationIntents> => {
  const name = requireTable(table);
  const eventIds = [...new Set(input.eventIds ?? [])];
  if (eventIds.some((eventId) => typeof eventId !== "string" || !eventId)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Each event ID to replay must be a non-empty string"
    );
  }
  if (!input.allFailed && !eventIds.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Name the event IDs to replay, or replay all failed rows"
    );
  }
  if (input.allFailed && input.includePublished) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Published rows are replayed only by event ID"
    );
  }
  const statuses = input.includePublished
    ? ["failed", "published"]
    : ["failed"];
  const rows: ReplayedPublicationIntent[] = await manager.execute(
    `WITH target AS (
       SELECT "id", "status", "attempts", "last_error", "message_id"
       FROM ${name}
       WHERE "deleted_at" IS NULL
         AND "status" IN (SELECT jsonb_array_elements_text(?::jsonb))
         AND (? OR "event_id" IN (SELECT jsonb_array_elements_text(?::jsonb)))
       FOR UPDATE
     )
     UPDATE ${name} AS intent SET
       "status" = 'pending',
       "attempts" = 0,
       "next_attempt_at" = NULL,
       "failed_at" = NULL,
       "published_at" = NULL,
       "message_id" = NULL,
       "claimed_by" = NULL,
       "claim_expires_at" = NULL,
       "updated_at" = now()
     FROM target
     WHERE intent."id" = target."id"
     RETURNING intent."id", intent."event_id",
       target."status" AS previous_status,
       target."attempts" AS previous_attempts,
       target."last_error" AS previous_error,
       target."message_id" AS previous_message_id`,
    // Knex expands array bindings, so the lists travel as JSON.
    [
      JSON.stringify(statuses),
      Boolean(input.allFailed),
      JSON.stringify(eventIds),
    ]
  );
  const replayed = new Set(rows.map((row) => row.event_id));
  return {
    replayed: rows.sort((a, b) =>
      a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0
    ),
    skipped: eventIds.filter((eventId) => !replayed.has(eventId)),
  };
};
