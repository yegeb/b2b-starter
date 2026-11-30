import { setTimeout as sleep } from "node:timers/promises";
import type {
  ISearchModuleService,
  MedusaContainer,
  SearchTypes,
} from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";

/**
 * Waits until the app's start-up seed makes the index ready, and returns the
 * last status read.
 *
 * The app seeds its search indexes in the background when it starts. The test
 * runner copies the database to a template in the first `beforeEach` and
 * closes the other connections to do it, which stops a seed that is still
 * running. Call this in `beforeAll`, so that the template and every restored
 * database contain a ready index.
 */
export const waitForSearchIndexReady = async (
  container: MedusaContainer,
  name: string,
  { timeoutMs = 60_000 } = {}
): Promise<SearchTypes.SearchIndexStatus | undefined> => {
  const searchModule = container.resolve<ISearchModuleService>(Modules.SEARCH);

  return waitForValue(
    async () =>
      (await searchModule.listIndexes()).find((index) => index.name === name)
        ?.status,
    (status) => status === "ready" || status === "error",
    { timeoutMs, intervalMs: 100 }
  );
};

/** A product hit from `POST /store/search`, as the storefront reads it. */
export type ProductSearchHit = {
  id: string;
  title?: string | null;
  category?: string[];
  min_price_usd?: number | null;
  max_price_usd?: number | null;
  original_price_usd?: number | null;
  on_sale_usd?: boolean | null;
  [field: string]: unknown;
};

/**
 * Searches the product index through the store route that the storefront
 * calls, and returns the document of each hit. The publishable key in
 * `storeHeaders` selects the sales channels.
 */
export const searchProducts = async (
  api,
  storeHeaders,
  q: string
): Promise<ProductSearchHit[]> => {
  const response = await api.post(
    "/store/search",
    { entity: "product", filters: { q } },
    storeHeaders
  );

  return response.data.results[0].hits.map(
    (hit: { id: string; document: Omit<ProductSearchHit, "id"> }) => ({
      ...hit.document,
      id: hit.id,
    })
  );
};

/** The hit for one product, or undefined when the search does not return it. */
export const findProductHit = async (
  api,
  storeHeaders,
  q: string,
  productId: string
): Promise<ProductSearchHit | undefined> =>
  (await searchProducts(api, storeHeaders, q)).find(
    (hit) => hit.id === productId
  );

/**
 * Reads a value until `accept` returns true or the time limit ends, and
 * returns the last value read. The index refreshes from events after the
 * request that caused them completes, so a test reads it again until the
 * change arrives. The caller asserts on the returned value, so a value that
 * never arrives fails with a readable difference.
 */
export const waitForValue = async <T>(
  read: () => Promise<T>,
  accept: (value: T) => boolean,
  { timeoutMs = 15_000, intervalMs = 250 } = {}
): Promise<T> => {
  const deadline = Date.now() + timeoutMs;
  let value = await read();

  while (!accept(value) && Date.now() < deadline) {
    await sleep(intervalMs);
    value = await read();
  }

  return value;
};
