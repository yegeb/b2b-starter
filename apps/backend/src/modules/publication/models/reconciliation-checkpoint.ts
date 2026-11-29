import { model } from "@medusajs/framework/utils";

/**
 * How far the worker reconciliation pass has reconciled one source.
 *
 * Every commit marker of the source created before `reconciled_until` was
 * decided by a completed page: it was staged, it already had its intent or it
 * was not eligible. The next pass starts at `reconciled_until` minus the
 * overlap, so a marker whose transaction committed late is still read.
 */
export const ReconciliationCheckpoint = model
  .define("publication_reconciliation_checkpoint", {
    id: model.id({ prefix: "pubchk" }).primaryKey(),
    source: model.text(),
    reconciled_until: model.dateTime(),
  })
  .indexes([
    {
      name: "IDX_publication_reconciliation_checkpoint_source_unique",
      on: ["source"],
      unique: true,
      where: null,
    },
  ]);
