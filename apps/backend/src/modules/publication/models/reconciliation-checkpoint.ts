import { model } from "@medusajs/framework/utils";

/**
 * How far the worker reconciliation pass has reconciled one source.
 *
 * Every commit marker of the source created before `reconciled_until` was
 * decided by a completed page: it was staged, it already had its intent or it
 * was not eligible. The next pass starts at `reconciled_until` minus the
 * overlap, so a marker whose transaction committed late is still read.
 *
 * `covered_from` is the coverage start that the module migration records. A
 * pass never reads a marker created before it, also inside the overlap, so a
 * record committed before the module was installed gets no intent. Null means
 * that the source has no coverage start and the pass reads every marker.
 */
export const ReconciliationCheckpoint = model
  .define("publication_reconciliation_checkpoint", {
    id: model.id({ prefix: "pubchk" }).primaryKey(),
    source: model.text(),
    reconciled_until: model.dateTime(),
    covered_from: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_publication_reconciliation_checkpoint_source_unique",
      on: ["source"],
      unique: true,
      where: null,
    },
  ]);
