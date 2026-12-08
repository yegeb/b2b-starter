/**
 * Worker pass that refreshes product search documents after a price list
 * starts or ends.
 *
 * The pricing calculation applies an active price list when the database time
 * is between its `starts_at` and `ends_at`, both inclusive. Time passing
 * changes the result, but no event reports that change. Each pass reads the
 * database time `until` and the checkpoint `from` of the previous pass. Then
 * it re-indexes the products of each active price list that:
 *
 * - started in (`from`, `until`], so the list applies at `until`, or
 * - ended in [`from`, `until`), so the list no longer applies at `until`.
 *
 * A list that ends at exactly `until` still applies, so the next pass handles
 * it. The windows of consecutive passes meet without a gap or an overlap. The
 * first pass has no checkpoint, so it handles every list that started or
 * ended before it.
 *
 * The pass advances the checkpoint to `until` only after every refresh
 * succeeds. A failed pass leaves the checkpoint, so the next pass repeats the
 * same window. A refresh is idempotent, so a repeated refresh is harmless.
 */

export const PRICE_LIST_SCHEDULE_SOURCE = "price-list-schedule";

/** Products per search refresh call. */
export const PRICE_LIST_SCHEDULE_BATCH_SIZE = 100;

export type PriceListScheduleWindow = {
  /** Null before the first pass. */
  from: Date | null;
  until: Date;
};

export type PriceListSchedulePassDependencies = {
  /** The database time, which the pricing calculation compares dates with. */
  now: () => Promise<Date>;
  loadCheckpoint: () => Promise<Date | null>;
  saveCheckpoint: (checkedUntil: Date) => Promise<unknown>;
  /** The active price lists that started or ended in the window. */
  listPriceListsInWindow: (window: PriceListScheduleWindow) => Promise<string[]>;
  productIdsForPriceLists: (priceListIds: string[]) => Promise<string[]>;
  /**
   * Re-indexes the products from their current prices and clears their cache
   * entries.
   */
  refreshProducts: (productIds: string[]) => Promise<unknown>;
};

export type PriceListSchedulePassOptions = {
  batchSize?: number;
};

export type PriceListSchedulePassResult = PriceListScheduleWindow & {
  price_list_ids: string[];
  product_ids: string[];
  /** False when the database time is not after the checkpoint. */
  advanced: boolean;
};

export async function runPriceListSchedulePass(
  dependencies: PriceListSchedulePassDependencies,
  { batchSize = PRICE_LIST_SCHEDULE_BATCH_SIZE }: PriceListSchedulePassOptions = {}
): Promise<PriceListSchedulePassResult> {
  const until = await dependencies.now();
  const from = await dependencies.loadCheckpoint();

  // The database clock did not move past the checkpoint, for example after
  // the clock moved back. The window is empty, and the checkpoint stays.
  if (from && from.getTime() >= until.getTime()) {
    return {
      from,
      until,
      price_list_ids: [],
      product_ids: [],
      advanced: false,
    };
  }

  const priceListIds = await dependencies.listPriceListsInWindow({
    from,
    until,
  });
  const productIds = priceListIds.length
    ? await dependencies.productIdsForPriceLists(priceListIds)
    : [];

  for (let start = 0; start < productIds.length; start += batchSize) {
    await dependencies.refreshProducts(
      productIds.slice(start, start + batchSize)
    );
  }

  await dependencies.saveCheckpoint(until);

  return {
    from,
    until,
    price_list_ids: priceListIds,
    product_ids: productIds,
    advanced: true,
  };
}
