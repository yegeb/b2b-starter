import { model } from "@medusajs/framework/utils";

/**
 * How far a scheduled search refresh pass has checked one source.
 *
 * The price list schedule pass refreshes the products of each active price
 * list that started or ended after `checked_until`, up to the database time
 * of the pass. Then it advances `checked_until` to that time.
 */
export const SearchRefreshCheckpoint = model
  .define("search_refresh_checkpoint", {
    id: model.id({ prefix: "srfchk" }).primaryKey(),
    source: model.text(),
    checked_until: model.dateTime(),
  })
  .indexes([
    {
      name: "IDX_search_refresh_checkpoint_source_unique",
      on: ["source"],
      unique: true,
      where: null,
    },
  ]);
