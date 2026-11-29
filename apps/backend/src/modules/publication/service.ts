import type { Context } from "@medusajs/framework/types";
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
  PUBLICATION_ENVELOPE_VERSION,
  PUBLICATION_KIND_TOPICS,
  PUBLICATION_MODULE_KINDS,
  PublicationIntentInput,
  PublicationModuleKind,
} from "./envelopes";
import { PublicationIntent, ReconciliationCheckpoint } from "./models";

export type StagedPublicationIntents = {
  /** Rows that this call inserted, in input order. */
  staged: { id: string; event_id: string }[];
  /** Event IDs that already had a row. Their rows are unchanged. */
  existing: string[];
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
