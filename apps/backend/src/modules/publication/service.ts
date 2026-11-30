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
  PublicationIntentInput,
  PublicationModuleKind,
} from "./envelopes";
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
  staged: { id: string; event_id: string }[];
  /** Event IDs that already had a row. Their rows are unchanged. */
  existing: string[];
};

export type PublicationIntentModuleOptions = {
  /** See `src/utils/pubsub-config.ts`. */
  publisher?: PublicationPublisherConfig;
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
  protected readonly publisherHost_: PublicationPublisherHost;
  /** Medusa calls these hooks when the application starts and stops. */
  readonly __hooks: NonNullable<IModuleService["__hooks"]>;

  constructor(
    container: Record<string, unknown>,
    options: PublicationIntentModuleOptions = {}
  ) {
    super(...arguments);
    this.publisherHost_ = new PublicationPublisherHost({
      table: "publication_intent",
      store: this,
      logger: container.logger as PublisherLogger,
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
