import type { Context, IModuleService } from "@medusajs/framework/types";
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex";
import {
  generateEntityId,
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils";
import {
  assertPublicationEnvelopeFits,
  PUBLICATION_ENVELOPE_VERSION,
  PUBLICATION_KIND_TOPICS,
  PUBLICATION_MODULE_KINDS,
  PublicationEnvelope,
  PublicationIntentInput,
  PublicationModuleKind,
  PublicationTopic,
} from "./envelopes";
import { PublicationIntent, ReconciliationCheckpoint } from "./models";
import type { PublicationPublisherConfig } from "../../utils/pubsub-config";
import { PublicationPublisher, type PublisherLogger } from "./publisher";
import { PubSubTransport, type PublicationTransport } from "./transport";

export type StagedPublicationIntents = {
  /** Rows that this call inserted, in input order. */
  staged: { id: string; event_id: string }[];
  /** Event IDs that already had a row. Their rows are unchanged. */
  existing: string[];
};

/** One row that a publisher claimed for one lease. */
export type ClaimedPublicationIntent = {
  id: string;
  event_id: string;
  topic: PublicationTopic;
  kind: PublicationModuleKind;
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

export type PublicationIntentModuleOptions = {
  /** See `src/utils/pubsub-config.ts`. */
  publisher?: PublicationPublisherConfig;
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

const assertIntent = (input: PublicationIntentInput) => {
  const { envelope } = input;
  const problem = !PUBLICATION_MODULE_KINDS.includes(
    input.kind as PublicationModuleKind
  )
    ? `kind ${input.kind} is not stored by the publication module`
    : envelope?.version !== PUBLICATION_ENVELOPE_VERSION
    ? `envelope version must be ${PUBLICATION_ENVELOPE_VERSION}`
    : envelope.event_id !== input.event_id
    ? "envelope event_id must equal the intent event_id"
    : envelope.kind !== input.kind
    ? "envelope kind must equal the intent kind"
    : PUBLICATION_KIND_TOPICS[input.kind] !== input.topic
    ? `kind ${input.kind} belongs to topic ${
        PUBLICATION_KIND_TOPICS[input.kind]
      }`
    : undefined;
  if (problem) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, problem);
  }
  assertPublicationEnvelopeFits(envelope);
};

/**
 * Durable publication intents for transitions whose commit spans modules or
 * belongs to the framework: approval requests and placed orders (CMPE 48A
 * task E2). The worker publisher (E3) reads the pending rows.
 */
class PublicationModuleService extends MedusaService({
  PublicationIntent,
  ReconciliationCheckpoint,
}) {
  protected readonly logger_: PublisherLogger;
  protected readonly publisherConfig_: PublicationPublisherConfig | undefined;
  protected publisher_: PublicationPublisher | undefined;
  protected transport_: PublicationTransport | undefined;
  /** Medusa calls these hooks when the application starts and stops. */
  readonly __hooks: NonNullable<IModuleService["__hooks"]>;

  constructor(
    container: Record<string, unknown>,
    options: PublicationIntentModuleOptions = {}
  ) {
    super(...arguments);
    this.logger_ = container.logger as PublisherLogger;
    this.publisherConfig_ = options.publisher;
    this.__hooks = {
      onApplicationStart: () => this.startPublisher_(),
      onApplicationPrepareShutdown: () => this.stopPublisher_(),
      onApplicationShutdown: () => this.stopPublisher_(),
    };
  }

  /** The publisher of this process, when the configuration enables one. */
  get publisher(): PublicationPublisher | undefined {
    return this.publisher_;
  }

  protected async startPublisher_(): Promise<void> {
    const config = this.publisherConfig_;
    if (!config || this.publisher_) {
      return;
    }
    if (!config.enabled) {
      const message = `Publication publisher disabled: ${config.reason}. Pending publication intents stay pending.`;
      if (config.expected) {
        this.logger_.warn(message);
      } else {
        this.logger_.info(message);
      }
      return;
    }
    try {
      this.transport_ = new PubSubTransport({
        projectId: config.projectId,
        topicNames: config.topicNames,
        publishTimeoutMs: config.publishTimeoutMs,
      });
      this.publisher_ = new PublicationPublisher(
        { store: this, transport: this.transport_, logger: this.logger_ },
        config
      );
      this.logger_.info(
        `Publication publisher target project=${config.projectId} ` +
          `topics=${Object.values(config.topicNames).join(",")} ` +
          `emulator=${config.emulatorHost ? "yes" : "no"}`
      );
      this.publisher_.start();
    } catch (error) {
      // Medusa ignores errors from application hooks, so log this one.
      this.logger_.error(
        `Publication publisher did not start: ${(error as Error).message}`,
        error
      );
      throw error;
    }
  }

  protected async stopPublisher_(): Promise<void> {
    const publisher = this.publisher_;
    const transport = this.transport_;
    this.publisher_ = undefined;
    this.transport_ = undefined;
    await publisher?.stop();
    await transport?.close();
  }

  /**
   * Insert one pending row for each new `event_id` in one transaction. A row
   * that exists is left unchanged, so every staging path and every retry can
   * call this method for the same effect.
   */
  @InjectManager()
  async stagePublicationIntents(
    inputs: PublicationIntentInput[],
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<StagedPublicationIntents> {
    return this.stagePublicationIntents_(inputs, sharedContext);
  }

  @InjectTransactionManager()
  protected async stagePublicationIntents_(
    inputs: PublicationIntentInput[],
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<StagedPublicationIntents> {
    inputs.forEach(assertIntent);
    const unique = [
      ...new Map(inputs.map((input) => [input.event_id, input])).values(),
    ];
    if (!unique.length) {
      return { staged: [], existing: [] };
    }

    const values = unique.map(
      () => "(?, ?, ?, ?, CAST(? AS jsonb), 'pending')"
    );
    const params = unique.flatMap((input) => [
      generateEntityId(undefined, "pubint"),
      input.event_id,
      input.topic,
      input.kind,
      JSON.stringify(input.envelope),
    ]);
    const rows: { id: string; event_id: string }[] =
      await sharedContext.transactionManager!.execute(
        `INSERT INTO "publication_intent" ("id", "event_id", "topic", "kind", "envelope", "status")
         VALUES ${values.join(", ")}
         ON CONFLICT ("event_id") DO NOTHING
         RETURNING "id", "event_id"`,
        params
      );

    const inserted = new Map(rows.map((row) => [row.event_id, row.id]));
    return {
      staged: unique
        .filter((input) => inserted.has(input.event_id))
        .map((input) => ({
          id: inserted.get(input.event_id)!,
          event_id: input.event_id,
        })),
      existing: unique
        .filter((input) => !inserted.has(input.event_id))
        .map((input) => input.event_id),
    };
  }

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
  @InjectManager()
  async claimPublicationIntents(
    input: ClaimPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ClaimedPublicationIntent[]> {
    return this.claimPublicationIntents_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async claimPublicationIntents_(
    input: ClaimPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ClaimedPublicationIntent[]> {
    const owner = requireOwner(input.owner);
    const limit = positiveInteger("limit", input.limit);
    const leaseMs = positiveInteger("leaseMs", input.leaseMs);
    const rows: (Omit<ClaimedPublicationIntent, "claim_expires_at"> & {
      claim_expires_at: Date | string;
      created_at: Date | string;
    })[] = await sharedContext.transactionManager!.execute(
      `WITH due AS (
         SELECT "id" FROM "publication_intent"
         WHERE "status" = 'pending'
           AND "deleted_at" IS NULL
           AND ("next_attempt_at" IS NULL OR "next_attempt_at" <= now())
           AND ("claim_expires_at" IS NULL OR "claim_expires_at" <= now())
         ORDER BY "created_at", "id"
         LIMIT ?
         FOR UPDATE SKIP LOCKED
       )
       UPDATE "publication_intent" AS intent SET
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
  }

  /**
   * Mark one row `published` after the topic acknowledged its message. Any
   * publisher can mark a `pending` row, also after its own lease ended,
   * because the message exists. A row that is already `published` is left
   * unchanged and the method returns false.
   */
  @InjectManager()
  async markPublicationIntentPublished(
    id: string,
    messageId: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.markPublicationIntentPublished_(id, messageId, sharedContext);
  }

  @InjectTransactionManager()
  protected async markPublicationIntentPublished_(
    id: string,
    messageId: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    const rows: { id: string }[] =
      await sharedContext.transactionManager!.execute(
        `UPDATE "publication_intent" SET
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
  }

  /**
   * End the claim of `owner` on one `pending` row after a failed publish and
   * make the row due again after `delayMs`. A claim that another publisher
   * took after the lease ended is left unchanged and the method returns
   * false.
   */
  @InjectManager()
  async schedulePublicationIntentRetry(
    id: string,
    input: { owner: string; delayMs: number; error: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.schedulePublicationIntentRetry_(id, input, sharedContext);
  }

  @InjectTransactionManager()
  protected async schedulePublicationIntentRetry_(
    id: string,
    input: { owner: string; delayMs: number; error: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    const owner = requireOwner(input.owner);
    const delayMs = nonNegativeInteger("delayMs", input.delayMs);
    const rows: { id: string }[] =
      await sharedContext.transactionManager!.execute(
        `UPDATE "publication_intent" SET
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
  }

  /**
   * End the claim of `owner` on one `pending` row and set the terminal
   * `failed` status with the redacted `reason`. No publisher claims the row
   * again until an operator replays it. A claim that another publisher took
   * after the lease ended is left unchanged and the method returns false.
   */
  @InjectManager()
  async failPublicationIntent(
    id: string,
    input: { owner: string; reason: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.failPublicationIntent_(id, input, sharedContext);
  }

  @InjectTransactionManager()
  protected async failPublicationIntent_(
    id: string,
    input: { owner: string; reason: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    const owner = requireOwner(input.owner);
    if (typeof input.reason !== "string" || !input.reason.trim()) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "A failure reason is required"
      );
    }
    const rows: { id: string }[] =
      await sharedContext.transactionManager!.execute(
        `UPDATE "publication_intent" SET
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
  }

  /**
   * Operator replay: set the selected `failed` rows, and with
   * `includePublished` also `published` rows, back to `pending` with a new
   * attempt budget. The publisher then sends each envelope again with the
   * same event ID. The previous status, attempts, error and message ID of
   * each row are returned for the replay record. `last_error` keeps the
   * reason until the next attempt. Pending rows are never changed.
   */
  @InjectManager()
  async replayPublicationIntents(
    input: ReplayPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ReplayedPublicationIntents> {
    return this.replayPublicationIntents_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async replayPublicationIntents_(
    input: ReplayPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ReplayedPublicationIntents> {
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
    const rows: ReplayedPublicationIntent[] =
      await sharedContext.transactionManager!.execute(
        `WITH target AS (
           SELECT "id", "status", "attempts", "last_error", "message_id"
           FROM "publication_intent"
           WHERE "deleted_at" IS NULL
             AND "status" IN (SELECT jsonb_array_elements_text(?::jsonb))
             AND (? OR "event_id" IN (SELECT jsonb_array_elements_text(?::jsonb)))
           FOR UPDATE
         )
         UPDATE "publication_intent" AS intent SET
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
  }

  /**
   * Move the checkpoint of one source forward to `reconciledUntil`. A value
   * older than the stored one leaves it unchanged, so two passes that finish
   * in any order keep the furthest point that one of them reached.
   */
  @InjectManager()
  async advanceReconciliationCheckpoint(
    source: string,
    reconciledUntil: Date,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<Date> {
    return this.advanceReconciliationCheckpoint_(
      source,
      reconciledUntil,
      sharedContext
    );
  }

  @InjectTransactionManager()
  protected async advanceReconciliationCheckpoint_(
    source: string,
    reconciledUntil: Date,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<Date> {
    const [row]: { reconciled_until: Date | string }[] =
      await sharedContext.transactionManager!.execute(
        `INSERT INTO "publication_reconciliation_checkpoint" ("id", "source", "reconciled_until")
         VALUES (?, ?, CAST(? AS timestamptz))
         ON CONFLICT ("source") DO UPDATE SET
           "reconciled_until" = GREATEST(
             "publication_reconciliation_checkpoint"."reconciled_until",
             EXCLUDED."reconciled_until"
           ),
           "updated_at" = now()
         RETURNING "reconciled_until"`,
        [
          generateEntityId(undefined, "pubchk"),
          source,
          reconciledUntil.toISOString(),
        ]
      );
    return new Date(row.reconciled_until);
  }
}

export default PublicationModuleService;
