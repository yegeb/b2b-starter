import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  SEARCH_REFRESH_MODULE,
  SearchRefreshModuleService,
} from "../../../src/modules/search-refresh";
import { PRICE_LIST_SCHEDULE_SOURCE } from "../../../src/workflows/search/price-list-schedule-pass";
import { refreshPriceListScheduleSearch } from "../../../src/workflows/search/refresh-price-list-schedule";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { adminHeaders, createAdminUser } from "../../utils/admin";
import {
  findProductHit,
  SearchIngestionTracker,
  trackSearchIngestion,
  waitForSearchIndexReady,
  waitForValue,
} from "../../utils/search";
import { productSeeder, salesChannelSeeder } from "../../utils/seeder";
import {
  generatePublishableKey,
  generateStoreHeaders,
} from "../../utils/store";

jest.setTimeout(120 * 1000);

/*
  A price list that reaches its start or end date changes prices without an
  event. Each test waits until the database time passes that date, shows that
  the search hit is still stale, and runs the worker pass that the scheduled
  job runs. Then it searches through `POST /store/search`, the route that the
  storefront calls. `integration-tests/setup.js` turns the scheduled job off,
  so only the test runs passes.

  The suite runs with the local event bus, and with the Redis event bus when
  REDIS_URL is set. It waits for the result of each event in the search
  index, which works with both.
*/

const PRODUCT_TITLE = "Walnut Monitor Stand";
const ORIGINAL_USD = 100;
const SALE_USD = 60;
const DATE_OFFSET_MS = 3_000;

medusaIntegrationTestRunner({
  env: {},
  testSuite: ({ api, getContainer, dbConnection }) => {
    let storeHeaders, product, variant;
    let ingestion: SearchIngestionTracker;

    const readHit = () =>
      findProductHit(api, storeHeaders, PRODUCT_TITLE, product.id);

    const runPass = async () => {
      const result = await refreshPriceListScheduleSearch(getContainer());
      expect(result).toBeDefined();
      return result!;
    };

    const checkedUntil = () =>
      getContainer()
        .resolve<SearchRefreshModuleService>(SEARCH_REFRESH_MODULE)
        .retrieveCheckedUntil(PRICE_LIST_SCHEDULE_SOURCE);

    const databaseNow = async () => {
      const {
        rows: [row],
      } = await dbConnection.raw("select now() as now");
      return new Date(row.now);
    };

    const waitUntilDatabaseTimePasses = async (time: Date) => {
      const now = await waitForValue(databaseNow, (value) => value > time, {
        timeoutMs: DATE_OFFSET_MS * 5,
        intervalMs: 200,
      });
      expect(now.getTime()).toBeGreaterThan(time.getTime());
    };

    const inDatabaseTime = async (offsetMs: number) =>
      new Date((await databaseNow()).getTime() + offsetMs);

    // Waits until the search index applies `price-list.created` and no other
    // event is in progress, so a later stale read cannot come from an event
    // that is still in progress.
    const createPriceList = async (data: Record<string, unknown>) => {
      const {
        data: { price_list: priceList },
      } = await api.post(
        "/admin/price-lists",
        {
          title: "Weekend sale",
          description: "Lower monitor stand prices",
          type: "sale",
          status: "active",
          prices: [
            { variant_id: variant.id, currency_code: "usd", amount: SALE_USD },
          ],
          ...data,
        },
        adminHeaders
      );
      expect(
        await ingestion.waitForApplied("price-list.created", priceList.id)
      ).toBe(true);
      expect(await ingestion.waitForIdle()).toBe(true);
      return priceList;
    };

    const originalPrice = expect.objectContaining({
      min_price_usd: ORIGINAL_USD,
      original_price_usd: ORIGINAL_USD,
      on_sale_usd: false,
    });

    const salePrice = expect.objectContaining({
      min_price_usd: SALE_USD,
      original_price_usd: ORIGINAL_USD,
      on_sale_usd: true,
    });

    beforeAll(async () => {
      expect(describeRuntimeProviders(getContainer()).eventBus.service).toBe(
        process.env.REDIS_URL ? "RedisEventBusService" : "LocalEventBusService"
      );
      expect(await waitForSearchIndexReady(getContainer(), "product")).toEqual(
        "ready"
      );
    });

    beforeEach(async () => {
      ingestion = trackSearchIngestion(getContainer());
      await createAdminUser(adminHeaders, getContainer(), api);

      const salesChannel = await salesChannelSeeder({
        api,
        adminHeaders,
        data: { name: "Search channel" },
      });
      const publishableKey = await generatePublishableKey(getContainer());
      await api.post(
        `/admin/api-keys/${publishableKey.id}/sales-channels`,
        { add: [salesChannel.id] },
        adminHeaders
      );
      storeHeaders = generateStoreHeaders({ publishableKey });

      product = await productSeeder({
        api,
        adminHeaders,
        data: {
          title: PRODUCT_TITLE,
          handle: "walnut-monitor-stand",
          sales_channels: [{ id: salesChannel.id }],
          variants: [
            {
              title: "Walnut Monitor Stand",
              sku: "walnut-monitor-stand",
              manage_inventory: false,
              prices: [{ currency_code: "usd", amount: ORIGINAL_USD }],
              options: { size: "large", color: "green" },
            },
          ],
        },
      });
      variant = product.variants[0];

      expect(
        await waitForValue(readHit, (hit) => hit?.min_price_usd === ORIGINAL_USD)
      ).toEqual(originalPrice);
      // The product, variant and option events of the setup can still be in
      // progress after the first hit appears.
      expect(await ingestion.waitForIdle()).toBe(true);
    });

    afterEach(() => {
      ingestion.restore();
    });

    it("shows the sale price after the start date passes, in the first pass", async () => {
      expect(await checkedUntil()).toBeNull();
      const startsAt = await inDatabaseTime(DATE_OFFSET_MS);
      const priceList = await createPriceList({
        starts_at: startsAt.toISOString(),
      });
      expect(await readHit()).toEqual(originalPrice);

      await waitUntilDatabaseTimePasses(startsAt);
      // No event reports the start, so the index is stale until a pass runs.
      expect(await readHit()).toEqual(originalPrice);

      const pass = await runPass();

      expect(pass).toEqual(
        expect.objectContaining({
          from: null,
          price_list_ids: [priceList.id],
          product_ids: [product.id],
          advanced: true,
        })
      );
      expect(await readHit()).toEqual(salePrice);
      expect(await checkedUntil()).toEqual(pass.until);
    });

    it("restores the original price after the end date passes, from the checkpoint", async () => {
      const first = await runPass();
      const endsAt = await inDatabaseTime(DATE_OFFSET_MS);
      const priceList = await createPriceList({
        ends_at: endsAt.toISOString(),
      });
      expect(await readHit()).toEqual(salePrice);

      await waitUntilDatabaseTimePasses(endsAt);
      // No event reports the end, so the index is stale until a pass runs.
      expect(await readHit()).toEqual(salePrice);

      const pass = await runPass();

      expect(pass).toEqual(
        expect.objectContaining({
          from: first.until,
          price_list_ids: [priceList.id],
          product_ids: [product.id],
          advanced: true,
        })
      );
      expect(await readHit()).toEqual(originalPrice);
      expect(await checkedUntil()).toEqual(pass.until);

      // The next window starts after the end date, so the list is done.
      const next = await runPass();
      expect(next).toEqual(
        expect.objectContaining({
          from: pass.until,
          price_list_ids: [],
          product_ids: [],
        })
      );
    });

    it("keeps the checkpoint when the refresh fails, so the next pass repeats the window", async () => {
      const first = await runPass();
      const startsAt = await inDatabaseTime(DATE_OFFSET_MS);
      const priceList = await createPriceList({
        starts_at: startsAt.toISOString(),
      });
      await waitUntilDatabaseTimePasses(startsAt);

      // Only the pass re-indexes with `product.updated` here.
      ingestion.failNext(
        (event) => event.name === "product.updated",
        new Error("search provider unavailable")
      );
      await expect(runPass()).rejects.toThrow("search provider unavailable");

      expect(await checkedUntil()).toEqual(first.until);
      expect(await readHit()).toEqual(originalPrice);

      const retry = await runPass();

      expect(retry).toEqual(
        expect.objectContaining({
          from: first.until,
          price_list_ids: [priceList.id],
          product_ids: [product.id],
        })
      );
      expect(await readHit()).toEqual(salePrice);
    });

    it("keeps the newer price when an event overlaps a scheduled refresh", async () => {
      const priceList = await createPriceList({
        starts_at: (await inDatabaseTime(-DATE_OFFSET_MS)).toISOString(),
        prices: [],
      });
      const batch = (body: Record<string, unknown>) =>
        api.post(`/admin/price-lists/${priceList.id}/prices/batch`, body, adminHeaders);
      const { data: { created: [price] } } = await batch({
        create: [{ variant_id: variant.id, currency_code: "usd", amount: 60 }],
      });
      expect(await ingestion.waitForIdle()).toBe(true);
      expect(await waitForValue(readHit, (hit) => hit?.min_price_usd === 60)).toEqual(salePrice);

      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const graph = query.graph.bind(query);
      let release!: () => void;
      let announce!: () => void;
      const paused = new Promise<void>((resolve) => { announce = resolve; });
      const resume = new Promise<void>((resolve) => { release = resolve; });
      let intercepted = false;
      const spy = jest.spyOn(query, "graph").mockImplementation(async (args) => {
        const result = await graph(args);
        if (!intercepted && args.fields?.includes("variants.calculated_price.calculated_amount") &&
          result.data.some((row: any) => row.variants?.some((item: any) => item.calculated_price?.calculated_amount === 60))) {
          intercepted = true;
          announce();
          await resume;
        }
        return result;
      });
      const pass = runPass();
      try {
        await paused;
        await batch({ update: [{ id: price.id, variant_id: variant.id, currency_code: "usd", amount: 50 }] });
        await waitForValue(readHit, (hit) => hit?.min_price_usd === 50, {
          timeoutMs: 1_000,
          intervalMs: 50,
        });
      } finally {
        release();
        spy.mockRestore();
      }
      await pass;
      expect(await waitForValue(readHit, (hit) => hit?.min_price_usd === 50)).toEqual(
        expect.objectContaining({ min_price_usd: 50 })
      );
      expect(await ingestion.waitForIdle()).toBe(true);
      expect((await readHit())?.min_price_usd).toBe(50);
    });

    it("leaves a draft price list out when its start date passes", async () => {
      await runPass();
      const startsAt = await inDatabaseTime(DATE_OFFSET_MS);
      await createPriceList({
        status: "draft",
        starts_at: startsAt.toISOString(),
      });
      await waitUntilDatabaseTimePasses(startsAt);

      const pass = await runPass();

      expect(pass).toEqual(
        expect.objectContaining({ price_list_ids: [], product_ids: [] })
      );
      expect(await readHit()).toEqual(originalPrice);
    });
  },
});
