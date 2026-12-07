import type {
  ISearchModuleService,
  MedusaContainer,
} from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  Modules,
  PriceListStatus,
  ProductWorkflowEvents,
} from "@medusajs/framework/utils";
import type { Knex } from "@medusajs/framework/mikro-orm/knex";
import {
  SEARCH_REFRESH_MODULE,
  SearchRefreshModuleService,
} from "../../modules/search-refresh";
import {
  GraphQuery,
  productIdsForPriceLists,
} from "../../search/helpers/price-lists";
import { ingestProductSearchEvent } from "../../search/helpers/serialized-ingestion";
import { clearCachedProducts } from "../../utils/product-cache";
import {
  PRICE_LIST_SCHEDULE_SOURCE,
  PriceListSchedulePassOptions,
  PriceListSchedulePassResult,
  PriceListScheduleWindow,
  runPriceListSchedulePass,
} from "./price-list-schedule-pass";

/** The database time, which the pricing calculation compares dates with. */
async function databaseNow(container: MedusaContainer): Promise<Date> {
  const pg = container.resolve<Knex>(ContainerRegistrationKeys.PG_CONNECTION);
  const {
    rows: [row],
  } = await pg.raw<{ rows: { now: Date | string }[] }>(
    "select now() as now"
  );

  return new Date(row.now);
}

/** The active price lists that started or ended in the window. */
async function listPriceListsInWindow(
  query: GraphQuery,
  { from, until }: PriceListScheduleWindow
): Promise<string[]> {
  const started = from ? { $gt: from, $lte: until } : { $lte: until };
  const ended = from ? { $gte: from, $lt: until } : { $lt: until };

  const results = await Promise.all(
    [{ starts_at: started }, { ends_at: ended }].map((dateFilter) =>
      query.graph({
        entity: "price_list",
        fields: ["id"],
        filters: { status: PriceListStatus.ACTIVE, ...dateFilter },
      })
    )
  );

  return Array.from(
    new Set(
      results.flatMap(({ data }) =>
        (data as { id: string }[]).map((priceList) => priceList.id)
      )
    )
  );
}

/**
 * Runs one price list schedule pass against the application container. See
 * `price-list-schedule-pass.ts` for the window rules. Returns undefined when
 * the application has no Search Module.
 */
export async function refreshPriceListScheduleSearch(
  container: MedusaContainer,
  options: PriceListSchedulePassOptions = {}
): Promise<PriceListSchedulePassResult | undefined> {
  const searchModule = container.resolve<ISearchModuleService | undefined>(
    Modules.SEARCH,
    { allowUnregistered: true }
  );

  if (!searchModule) {
    return undefined;
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const searchRefresh = container.resolve<SearchRefreshModuleService>(
    SEARCH_REFRESH_MODULE
  );

  return runPriceListSchedulePass(
    {
      now: () => databaseNow(container),
      loadCheckpoint: () =>
        searchRefresh.retrieveCheckedUntil(PRICE_LIST_SCHEDULE_SOURCE),
      saveCheckpoint: (checkedUntil) =>
        searchRefresh.advanceCheckedUntil(
          PRICE_LIST_SCHEDULE_SOURCE,
          checkedUntil
        ),
      listPriceListsInWindow: (window) => listPriceListsInWindow(query, window),
      productIdsForPriceLists: (priceListIds) =>
        productIdsForPriceLists(query, priceListIds),
      // The Search Module applies the event to each index that declares it,
      // the same way it applies an event from the event bus. No event reports
      // the new prices to the Caching Module either, so the pass also clears
      // the cache entries of the products.
      refreshProducts: async (productIds) => {
        await ingestProductSearchEvent(container, {
          name: ProductWorkflowEvents.UPDATED,
          data: productIds.map((id) => ({ id })),
        });
        await clearCachedProducts(container, productIds);
      },
    },
    options
  );
}
