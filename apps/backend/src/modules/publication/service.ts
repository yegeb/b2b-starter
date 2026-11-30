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
  isUnroutedNotificationInput,
  PUBLICATION_ENVELOPE_VERSION,
  PUBLICATION_KIND_TOPICS,
  PUBLICATION_MODULE_KINDS,
  PublicationEnvelope,
  PublicationModuleKind,
  PublicationStageInput,
} from "./envelopes";
import { PublicationFailureCode } from "./failures";
import { PublicationIntent, ReconciliationCheckpoint } from "./models";
import {
  claimOutboxRows,
  failOutboxRow,
  markOutboxRowPublished,
  replayOutboxRows,
  scheduleOutboxRowRetry,
  type ClaimedPublicationIntent,
  type ClaimPublicationIntentsInput,
  type ReplayedPublicationIntents,
  type ReplayPublicationIntentsInput,
} from "./outbox-store";
import type { PublicationPublisherConfig } from "../../utils/pubsub-config";
import type { PublicationPublisher, PublisherLogger } from "./publisher";
import { PublicationPublisherHost } from "./publisher-host";

export type {
  ClaimedPublicationIntent,
  ClaimPublicationIntentsInput,
  ReplayedPublicationIntent,
  ReplayedPublicationIntents,
  ReplayPublicationIntentsInput,
} from "./outbox-store";

export type StagedPublicationIntents = {
  /** Rows that this call inserted, in input order. */
  staged: {
    id: string;
    event_id: string;
    business_event_id: string;
    status: "pending" | "unrouted";
  }[];
  /**
   * Input event IDs that this call did not insert, because their business
   * event already had rows. The stored rows are unchanged.
   */
  existing: string[];
};

export type PublicationIntentModuleOptions = {
  /** See `src/utils/pubsub-config.ts`. */
  publisher?: PublicationPublisherConfig;
};

const assertIntent = (input: PublicationStageInput) => {
  const { envelope } = input;
  const unrouted = isUnroutedNotificationInput(input);
  // A notification row names its business event in the envelope. Any other
  // row is its own business event.
  const envelopeBusinessEventId = (envelope as { business_event_id?: unknown })
    ?.business_event_id;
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
    : typeof input.business_event_id !== "string" ||
      !input.business_event_id ||
      input.business_event_id !==
        (envelopeBusinessEventId === undefined
          ? input.event_id
          : envelopeBusinessEventId)
    ? "envelope business_event_id must equal the intent business_event_id"
    : unrouted &&
      (input.event_id !== input.business_event_id ||
        "recipient" in envelope ||
        !input.unrouted_reason.startsWith(
          `${PublicationFailureCode.NO_RECIPIENT}: `
        ))
    ? "an unrouted record needs the business event ID, no recipient and a NO_RECIPIENT reason"
    : undefined;
  if (problem) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, problem);
  }
  if (!unrouted) {
    assertPublicationEnvelopeFits(envelope as PublicationEnvelope);
  }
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
  protected readonly publisherHost_: PublicationPublisherHost;
  /** Medusa calls these hooks when the application starts and stops. */
  readonly __hooks: NonNullable<IModuleService["__hooks"]>;

  constructor(
    container: Record<string, unknown>,
    options: PublicationIntentModuleOptions = {}
  ) {
    super(...arguments);
    this.logger_ = container.logger as PublisherLogger;
    this.publisherHost_ = new PublicationPublisherHost({
      table: "publication_intent",
      store: this,
      logger: this.logger_,
      config: options.publisher,
    });
    this.__hooks = {
      onApplicationStart: () => this.publisherHost_.start(),
      onApplicationPrepareShutdown: () => this.publisherHost_.stop(),
      onApplicationShutdown: () => this.publisherHost_.stop(),
    };
  }

  /** The publisher of this process, when the configuration enables one. */
  get publisher(): PublicationPublisher | undefined {
    return this.publisherHost_.publisher;
  }

  /**
   * Stage the rows of each business event in one transaction. The first call
   * for a business event inserts all of its rows: a `pending` row for each
   * envelope, or the `unrouted` record of a notification effect with no
   * recipient. A later call for the same `business_event_id` inserts nothing,
   * also when it resolves other recipients, so every staging path and every
   * retry can call this method for the same effect.
   *
   * A transaction lock on each business event ID serializes concurrent calls
   * for one effect. The unique `event_id` index stays the last guard.
   */
  @InjectManager()
  async stagePublicationIntents(
    inputs: PublicationStageInput[],
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<StagedPublicationIntents> {
    const result = await this.stagePublicationIntents_(inputs, sharedContext);
    const reasons = new Map(
      inputs
        .filter(isUnroutedNotificationInput)
        .map((input) => [input.event_id, input.unrouted_reason])
    );
    for (const row of result.staged) {
      if (row.status === "unrouted") {
        // The reason names the rule only, never a customer detail.
        this.logger_.error(
          `Publication routing failed event_id=${row.event_id} ` +
            `reason=${reasons.get(row.event_id)}`
        );
      }
    }
    return result;
  }

  @InjectTransactionManager()
  protected async stagePublicationIntents_(
    inputs: PublicationStageInput[],
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<StagedPublicationIntents> {
    inputs.forEach(assertIntent);
    const unique = [
      ...new Map(inputs.map((input) => [input.event_id, input])).values(),
    ];
    if (!unique.length) {
      return { staged: [], existing: [] };
    }
    const manager = sharedContext.transactionManager!;

    // A business event has recipient envelopes or one unrouted record.
    const routed = new Map<string, boolean>();
    for (const input of unique) {
      const unrouted = isUnroutedNotificationInput(input);
      if (routed.get(input.business_event_id) === unrouted) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `business event ${input.business_event_id} has both recipients and an unrouted record`
        );
      }
      routed.set(input.business_event_id, !unrouted);
    }

    // Lock the business events in one order, so two calls cannot deadlock.
    const businessEventIds = [
      ...new Set(unique.map((input) => input.business_event_id)),
    ].sort();
    for (const businessEventId of businessEventIds) {
      await manager.execute(
        `SELECT pg_advisory_xact_lock(hashtextextended(?, 0))`,
        [`publication_intent:${businessEventId}`]
      );
    }
    // A soft-deleted row also decides its business event, as the unique
    // event ID index has no deleted_at scope.
    const decided: { business_event_id: string }[] = await manager.execute(
      `SELECT DISTINCT "business_event_id" FROM "publication_intent"
       WHERE "business_event_id" IN (SELECT jsonb_array_elements_text(?::jsonb))`,
      [JSON.stringify(businessEventIds)]
    );
    const decidedIds = new Set(decided.map((row) => row.business_event_id));
    const fresh = unique.filter(
      (input) => !decidedIds.has(input.business_event_id)
    );

    const rows: { id: string; event_id: string }[] = fresh.length
      ? await manager.execute(
          `INSERT INTO "publication_intent" ("id", "event_id", "business_event_id", "topic", "kind", "envelope", "status", "last_error", "failed_at")
           VALUES ${fresh
             .map(
               () =>
                 "(?, ?, ?, ?, ?, CAST(? AS jsonb), ?, ?, CASE WHEN ?::boolean THEN now() END)"
             )
             .join(", ")}
           ON CONFLICT ("event_id") DO NOTHING
           RETURNING "id", "event_id"`,
          fresh.flatMap((input) => {
            const unrouted = isUnroutedNotificationInput(input);
            return [
              generateEntityId(undefined, "pubint"),
              input.event_id,
              input.business_event_id,
              input.topic,
              input.kind,
              JSON.stringify(input.envelope),
              unrouted ? "unrouted" : "pending",
              unrouted ? input.unrouted_reason : null,
              unrouted,
            ];
          })
        )
      : [];

    const inserted = new Map(rows.map((row) => [row.event_id, row.id]));
    return {
      staged: unique
        .filter((input) => inserted.has(input.event_id))
        .map((input) => ({
          id: inserted.get(input.event_id)!,
          event_id: input.event_id,
          business_event_id: input.business_event_id,
          status: isUnroutedNotificationInput(input)
            ? ("unrouted" as const)
            : ("pending" as const),
        })),
      existing: unique
        .filter((input) => !inserted.has(input.event_id))
        .map((input) => input.event_id),
    };
  }

  /** See `claimOutboxRows` in `outbox-store.ts`. */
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
    return claimOutboxRows(
      sharedContext.transactionManager!,
      "publication_intent",
      input
    );
  }

  /** See `markOutboxRowPublished` in `outbox-store.ts`. */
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
    return markOutboxRowPublished(
      sharedContext.transactionManager!,
      "publication_intent",
      id,
      messageId
    );
  }

  /** See `scheduleOutboxRowRetry` in `outbox-store.ts`. */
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
    return scheduleOutboxRowRetry(
      sharedContext.transactionManager!,
      "publication_intent",
      id,
      input
    );
  }

  /** See `failOutboxRow` in `outbox-store.ts`. */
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
    return failOutboxRow(
      sharedContext.transactionManager!,
      "publication_intent",
      id,
      input
    );
  }

  /** See `replayOutboxRows` in `outbox-store.ts`. */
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
    return replayOutboxRows(
      sharedContext.transactionManager!,
      "publication_intent",
      input
    );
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
