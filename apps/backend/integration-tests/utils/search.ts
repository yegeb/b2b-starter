import { setTimeout as sleep } from "node:timers/promises";
import type {
  ISearchModuleService,
  MedusaContainer,
  SearchTypes,
} from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { PRODUCT_SEARCH_EVENT_PREFIX } from "../../src/search/helpers/serialized-ingestion";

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

type IngestedEvent = { name: string; data?: unknown };

const eventIds = (data: unknown): string[] =>
  (Array.isArray(data) ? data : [data])
    .map((entry) => (entry as { id?: unknown } | null)?.id)
    .filter((id): id is string => typeof id === "string");

export type SearchIngestionTracker = {
  /**
   * Waits until the index applied an event with this name for this ID.
   * Returns false when the time limit ends first.
   */
  waitForApplied: (name: string, id: string) => Promise<boolean>;
  /**
   * Waits until no event is in progress and none started for `quietMs`.
   * Returns false when the time limit ends first.
   */
  waitForIdle: (options?: { quietMs?: number }) => Promise<boolean>;
  /** Makes the next ingestion that `matches` selects throw `error`. */
  failNext: (matches: (event: IngestedEvent) => boolean, error: Error) => void;
  restore: () => void;
};

/**
 * Observes each event that the Search Module applies, through a spy on its
 * `ingest` method.
 *
 * The test app subscribes in the test process with both the local and the
 * Redis event bus, and a worker pass calls the same method. A test waits for
 * the result of an event instead of for a listener of the event bus, which
 * only the local event bus exposes. Call `restore` in `afterEach`.
 */
export const trackSearchIngestion = (
  container: MedusaContainer
): SearchIngestionTracker => {
  const searchModule = container.resolve<ISearchModuleService>(Modules.SEARCH);
  const ingest = searchModule.ingest.bind(searchModule);
  const applied: IngestedEvent[] = [];
  let inProgress = 0;
  let lastChange = Date.now();
  let failure:
    | { matches: (event: IngestedEvent) => boolean; error: Error }
    | undefined;

  const spy = jest
    .spyOn(searchModule, "ingest")
    .mockImplementation(async (event) => {
      const originalEvent = event;
      event = { ...event, name: event.name.startsWith(PRODUCT_SEARCH_EVENT_PREFIX)
        ? event.name.slice(PRODUCT_SEARCH_EVENT_PREFIX.length)
        : event.name };
      inProgress++;
      lastChange = Date.now();
      try {
        if (failure?.matches(event)) {
          const { error } = failure;
          failure = undefined;
          throw error;
        }
        const tasks = await ingest(originalEvent);
        applied.push(event);
        return tasks;
      } finally {
        inProgress--;
        lastChange = Date.now();
      }
    });

  return {
    waitForApplied: (name, id) =>
      waitForValue(
        async () =>
          applied.some(
            (event) => event.name === name && eventIds(event.data).includes(id)
          ),
        (done) => done
      ),
    waitForIdle: ({ quietMs = 500 } = {}) =>
      waitForValue(
        async () => inProgress === 0 && Date.now() - lastChange >= quietMs,
        (idle) => idle,
        { intervalMs: 100 }
      ),
    failNext: (matches, error) => {
      failure = { matches, error };
    },
    restore: () => spy.mockRestore(),
  };
};
