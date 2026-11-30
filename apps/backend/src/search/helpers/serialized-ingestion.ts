import type { Event, ISearchModuleService, MedusaContainer } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";

export const PRODUCT_SEARCH_EVENT_PREFIX = "product-search-ingestion:";
export const PRODUCT_SEARCH_LOCK_KEY = "product-search-ingestion";

export async function ingestProductSearchEvent(
  container: MedusaContainer,
  event: Event
): Promise<void> {
  const search = container.resolve<ISearchModuleService | undefined>(Modules.SEARCH, { allowUnregistered: true });
  if (!search) {
    return;
  }

  const locking = container.resolve(Modules.LOCKING);
  await locking.execute(
    PRODUCT_SEARCH_LOCK_KEY,
    () => search.ingest({ ...event, name: PRODUCT_SEARCH_EVENT_PREFIX + event.name }),
    { timeout: 60 * 60 }
  );
}
