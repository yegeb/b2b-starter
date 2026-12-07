import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { requestStorefrontCatalogRevalidation } from "../utils/storefront-revalidation";
import { refreshPriceListScheduleSearch } from "../workflows/search/refresh-price-list-schedule";

/**
 * Worker pass that refreshes product search documents after a price list
 * starts or ends. No event reports that change. See
 * `src/workflows/search/price-list-schedule-pass.ts`.
 *
 * Medusa runs scheduled jobs only in `worker` and `shared` processes. Every
 * minute the job re-indexes the products of each active price list that
 * started or ended since the previous pass. One lock lets only one pass run
 * at a time across the workers that share Redis. The same pass asks the
 * storefront to drop its shared catalog cache, whose prices changed too.
 *
 * Set `PRICE_LIST_SCHEDULE_SEARCH_JOB=off` to stop the scheduled pass in one
 * process, for example in a test that runs the passes itself.
 */
export const PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV =
  "PRICE_LIST_SCHEDULE_SEARCH_JOB";

export const PRICE_LIST_SCHEDULE_SEARCH_LOCK_KEY =
  "price-list-schedule-search-pass";

export function isPriceListScheduleSearchJobEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV]?.trim() !== "off";
}

export default async function refreshPriceListScheduleSearchJob(
  container: MedusaContainer
) {
  if (!isPriceListScheduleSearchJobEnabled()) {
    return;
  }
  const locking = container.resolve(Modules.LOCKING);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  await locking.execute(
    PRICE_LIST_SCHEDULE_SEARCH_LOCK_KEY,
    async () => {
      const result = await refreshPriceListScheduleSearch(container);
      if (result?.price_list_ids.length) {
        requestStorefrontCatalogRevalidation(logger);
      }
      if (result?.product_ids.length) {
        logger.info(
          `Price list schedule search pass re-indexed ${result.product_ids.length} products of ${result.price_list_ids.length} price lists`
        );
      }
    },
    { timeout: 1 }
  );
}

export const config = {
  name: "refresh-price-list-schedule-search",
  schedule: "* * * * *",
};
