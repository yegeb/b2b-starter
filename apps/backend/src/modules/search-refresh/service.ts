import type { Context } from "@medusajs/framework/types";
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex";
import {
  generateEntityId,
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaService,
} from "@medusajs/framework/utils";
import { SearchRefreshCheckpoint } from "./models";

/**
 * Checkpoints of the scheduled passes that refresh search documents after a
 * change that emits no event.
 */
class SearchRefreshModuleService extends MedusaService({
  SearchRefreshCheckpoint,
}) {
  /** The time up to which the source is checked, or null before its first pass. */
  @InjectManager()
  async retrieveCheckedUntil(
    source: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<Date | null> {
    const [checkpoint] = await this.listSearchRefreshCheckpoints(
      { source },
      { select: ["checked_until"] },
      sharedContext
    );

    return checkpoint ? new Date(checkpoint.checked_until) : null;
  }

  /**
   * Records that the source is checked up to `checkedUntil`, and returns the
   * stored time. The time only moves forward, so a pass that finishes late
   * never moves the checkpoint back.
   */
  @InjectManager()
  async advanceCheckedUntil(
    source: string,
    checkedUntil: Date,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<Date> {
    return this.advanceCheckedUntil_(source, checkedUntil, sharedContext);
  }

  @InjectTransactionManager()
  protected async advanceCheckedUntil_(
    source: string,
    checkedUntil: Date,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<Date> {
    const [row]: { checked_until: Date | string }[] =
      await sharedContext.transactionManager!.execute(
        `INSERT INTO "search_refresh_checkpoint" ("id", "source", "checked_until")
         VALUES (?, ?, CAST(? AS timestamptz))
         ON CONFLICT ("source") DO UPDATE SET
           "checked_until" = GREATEST(
             "search_refresh_checkpoint"."checked_until",
             EXCLUDED."checked_until"
           ),
           "updated_at" = now()
         RETURNING "checked_until"`,
        [
          generateEntityId(undefined, "srfchk"),
          source,
          checkedUntil.toISOString(),
        ]
      );

    return new Date(row.checked_until);
  }
}

export default SearchRefreshModuleService;
