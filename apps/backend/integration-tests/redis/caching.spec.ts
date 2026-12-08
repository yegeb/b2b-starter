import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  FeatureFlag,
  kebabCase,
  Modules,
  toCamelCase,
  upperCaseFirst,
} from "@medusajs/framework/utils";
import Redis from "ioredis";
import { SECOND_CLEAR_DELAY_MS } from "../../src/modules/caching/in-process-invalidation";
import { CACHE_KEY_PREFIX } from "../../src/utils/caching-config";
import { refreshPriceListScheduleSearch } from "../../src/workflows/search/refresh-price-list-schedule";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../utils/demo-store";
import { waitForSearchIndexReady } from "../utils/search";

jest.setTimeout(180 * 1000);

/*
  The Caching Module on a separate, disposable Redis (#305).

  The `test:integration:redis` script requires CACHE_REDIS_URL next to
  REDIS_URL, and the runner loads medusa-config.ts, so the application runs
  with the Redis Caching Module on, as in the cluster.

  The demo store has company A and company B. Company B joins a customer
  group with its own price list, so its buyer gets another price for the demo
  variant than the buyer of company A and a guest. Store product reads go
  through the cache: `GET /store/products` caches its result under a key that
  holds the pricing context, which holds the buyer's customer groups.

  A raw SQL update emits no event, so the cache keeps the old value. A test
  uses one to show that a read came from the cache.

  The cache clears the entries of an event in the process that emits it, at
  once and again SECOND_CLEAR_DELAY_MS later, and queues no event bus job for
  that (#338). A test that needs an entry to stay waits for the second clear
  of its earlier changes first.
*/

const passwords = generateDemoPasswords();
const COMPANY_B_PRICE = 37;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Wait until the second clear of every earlier event has run. */
const secondClearsDone = () => sleep(SECOND_CLEAR_DELAY_MS + 500);

// BullMQ numbers every job it adds to the event queue with this counter.
const EVENT_QUEUE_COUNTER = "RedisEventBusService:events-queue:id";

/** The entity type of a cache tag: `Product` of `Product:prod_1` or `Product:list:*`. */
const tagType = (tag: string) => tag.split(":")[0];

/** Repeat `read` until `accept` holds, for at most five seconds. */
const eventually = async <T>(read: () => Promise<T>, accept: (value: T) => boolean) => {
  let value = await read();
  for (let attempt = 0; attempt < 50 && !accept(value); attempt++) {
    await sleep(100);
    value = await read();
  }
  return value;
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let merchant: { headers: Record<string, string> };
    let buyerA: string;
    let buyerB: string;
    let cache: Redis;
    let shared: Redis;

    const cacheKeys = () => cache.keys(`${CACHE_KEY_PREFIX}*`);

    /*
      Medusa stores a cache entry after it answers (`void cachingModule.set`),
      so an entry can arrive after the response. A test that changes data
      after a read waits until the cache server stops changing, so the entry
      of the read cannot arrive after the change.
    */
    const cacheSettled = async () => {
      let previous = -1;
      let stable = 0;
      for (let attempt = 0; attempt < 50 && stable < 3; attempt++) {
        const size = await cache.dbsize();
        stable = size === previous ? stable + 1 : 0;
        previous = size;
        await sleep(100);
      }
    };

    /** The demo product as a guest (`undefined`) or a signed-in buyer sees it. */
    const readProduct = async (token?: string) => {
      const { storefront } = store.fixtures;
      const response = await api.get(
        `/store/products?id[]=${storefront.product_id}&region_id=${storefront.region_id}` +
          "&fields=id,title,*variants.calculated_price",
        store.headers(token)
      );
      expect(response.status).toBe(200);
      const [product] = response.data.products;
      const variant = product.variants.find(
        (candidate) => candidate.id === storefront.variant_id
      );
      return {
        title: product.title as string,
        price: variant.calculated_price.calculated_amount as number,
      };
    };

    const readPrices = async () => ({
      guest: (await readProduct()).price,
      buyerA: (await readProduct(buyerA)).price,
      buyerB: (await readProduct(buyerB)).price,
    });

    const companyPrices = (companyB: number) => ({
      guest: store.fixtures.storefront.unit_price,
      buyerA: store.fixtures.storefront.unit_price,
      buyerB: companyB,
    });

    /** Put company B in a new customer group with its own price list. */
    const giveCompanyBItsOwnPrice = async (priceList: Record<string, unknown> = {}) => {
      const { storefront, companies } = store.fixtures;
      const {
        data: { customer_group: group },
      } = await api.post(
        "/admin/customer-groups",
        { name: `Company B buyers ${Date.now()}` },
        merchant
      );
      await api.post(
        `/admin/companies/${companies.company_b.id}/customer-group`,
        { group_id: group.id },
        merchant
      );
      const {
        data: { price_list: list },
      } = await api.post(
        "/admin/price-lists",
        {
          title: "Company B contract",
          description: "Contract price of company B",
          type: "override",
          status: "active",
          rules: { "customer.groups.id": [group.id] },
          prices: [
            {
              variant_id: storefront.variant_id,
              currency_code: storefront.currency_code,
              amount: COMPANY_B_PRICE,
            },
          ],
          ...priceList,
        },
        merchant
      );
      return { group, list };
    };

    beforeAll(async () => {
      store = await seedDemoStore(api, getContainer(), passwords);
      merchant = store.adminHeaders(await store.token("merchant"));
      buyerA = await store.token("buyer_a");
      buyerB = await store.token("buyer_b");
      cache = new Redis(process.env.CACHE_REDIS_URL as string);
      shared = new Redis(process.env.REDIS_URL as string);
    });

    afterAll(async () => {
      await cache.quit();
      await shared.quit();
    });

    beforeEach(async () => {
      // The runner restores the database between tests. The cache must not
      // keep entries of records that no longer exist. This Redis is disposable.
      await cache.flushdb();
    });

    it("runs the Redis Caching Module and keeps its entries out of the shared Redis", async () => {
      expect(FeatureFlag.isFeatureEnabled("caching")).toBe(true);
      const caching = getContainer().resolve(Modules.CACHING) as any;
      expect(caching.constructor.name).toBe("CachingModuleService");

      expect(await cacheKeys()).toEqual([]);
      await readProduct();

      expect((await cacheKeys()).length).toBeGreaterThan(0);
      expect(await shared.keys(`${CACHE_KEY_PREFIX}*`)).toEqual([]);
      // The provider's default prefix must not appear in either Redis.
      expect(await shared.keys("mc:*")).toEqual([]);
      expect(await cache.keys("mc:*")).toEqual([]);
      // Sessions, events, workflows and locks never reach the cache server.
      for (const pattern of ["sess:*", "bull:*", "*workflow*", "*lock*"]) {
        expect(await cache.keys(pattern)).toEqual([]);
      }
    });

    const queuedJobs = async () => Number((await shared.get(EVENT_QUEUE_COUNTER)) ?? 0);

    /** Wait until the event queue counter stops changing, and return it. */
    const queueSettled = async () => {
      let previous = await queuedJobs();
      for (let attempt = 0; attempt < 30; attempt++) {
        await sleep(200);
        const current = await queuedJobs();
        if (current === previous && attempt >= 4) {
          return current;
        }
        previous = current;
      }
      return previous;
    };

    it("clears an entry in the emitting process, twice, without an event bus job", async () => {
      const eventBus = getContainer().resolve(Modules.EVENT_BUS) as any;
      // Nothing subscribes to every event, so an event without a subscriber
      // never becomes a job.
      expect(eventBus.eventToSubscribersMap.get("*") ?? []).toEqual([]);

      const { product_id: productId } = store.fixtures.storefront;
      const rename = (title: string) =>
        dbConnection.raw("update product set title = ? where id = ?", [title, productId]);
      // The second clears of the seed's events must not remove the entry.
      await secondClearsDone();
      const { title } = await readProduct();
      await cacheSettled();

      // A rename without an event: the read still comes from the cache.
      await rename("Renamed before the event");
      expect((await readProduct()).title).toBe(title);

      const jobsBefore = await queuedJobs();
      const emitted = Date.now();
      await eventBus.emit({ name: "caching-spec.product.updated", data: { id: productId } });

      // The first clear runs at once in this process.
      const first = await eventually(readProduct, (value) => value.title !== title);
      expect(first.title).toBe("Renamed before the event");

      // That read stored the entry again. Another rename without an event is
      // not visible until the second clear of the same event removes it.
      await cacheSettled();
      await rename("Renamed after the first clear");
      expect(Date.now() - emitted).toBeLessThan(SECOND_CLEAR_DELAY_MS);
      expect((await readProduct()).title).toBe("Renamed before the event");

      await sleep(SECOND_CLEAR_DELAY_MS - (Date.now() - emitted));
      const second = await eventually(
        readProduct,
        (value) => value.title === "Renamed after the first clear"
      );
      expect(second.title).toBe("Renamed after the first clear");

      expect(await queuedJobs()).toBe(jobsBefore);
    });

    it(
      "clears every entity type of the cached store reads with an event of that type",
      async () => {
        const container = getContainer();
        const caching = container.resolve(Modules.CACHING) as any;
        const eventBus = container.resolve(Modules.EVENT_BUS) as any;

        // Record each entry that Medusa stores, with the tags it gets.
        const stored = new Map<string, { args: any; tags: string[] }>();
        const set = caching.set.bind(caching);
        const spy = jest.spyOn(caching, "set").mockImplementation(async (args: any) => {
          const automatic =
            args.tags && !args.computeAutomaticTags ? [] : await caching.computeTags(args.data);
          stored.set(args.key, {
            args,
            tags: [...new Set<string>([...(args.tags ?? []), ...automatic])],
          });
          return set(args);
        });

        try {
          // The store reads of the load test journeys: the catalog as a guest
          // and as each company's buyer, a product page, and a cart from
          // creation to the order.
          await giveCompanyBItsOwnPrice();
          await readPrices();
          const { storefront } = store.fixtures;
          await api.get(
            `/store/products?id[]=${storefront.product_id}&region_id=${storefront.region_id}` +
              "&fields=*variants.calculated_price,+variants.inventory_quantity," +
              "+variants.manage_inventory,+variants.allow_backorder,+metadata,+tags",
            store.headers(buyerB)
          );
          await api.get(`/store/regions/${storefront.region_id}`, store.headers());
          const cart = await store.createCart("buyer_b", buyerB);
          expect((await store.completeCart(cart.id, buyerB)).type).toBe("order");
          await cacheSettled();
          await queueSettled();
          await secondClearsDone();
        } finally {
          spy.mockRestore();
        }

        const types = [...new Set([...stored.values()].flatMap(({ tags }) => tags.map(tagType)))].sort();
        // The cached reads hold the catalog, prices, regions, shipping and the
        // publishable API key.
        expect(types).toEqual(
          expect.arrayContaining(["ApiKey", "Product", "ProductVariant", "Region", "ShippingOption"])
        );
        console.log(`Cached entity types: ${types.join(", ")}`);

        for (const type of types) {
          const entries = [...stored.values()].filter(({ tags }) =>
            tags.some((tag) => tagType(tag) === type)
          );
          const ids = [
            ...new Set(
              entries.flatMap(({ tags }) =>
                tags
                  .filter((tag) => tagType(tag) === type && !tag.startsWith(`${type}:list:`))
                  .map((tag) => tag.slice(type.length + 1))
              )
            ),
          ];
          const keys = entries.map(({ args }) => `${CACHE_KEY_PREFIX}${args.key}`);

          // Store the entries again, as Medusa stored them.
          for (const { args } of entries) {
            await set(args);
          }
          expect(await cache.exists(...keys)).toBe(keys.length);

          const jobsBefore = await queuedJobs();
          const entity = kebabCase(type);
          expect(upperCaseFirst(toCamelCase(entity))).toBe(type);
          await eventBus.emit({
            name: `caching-spec.${entity}.updated`,
            data: { id: ids.length ? ids : "caching-spec-probe" },
          });

          const left = await eventually(
            () => cache.exists(...keys),
            (count) => count === 0
          );
          expect({ type, left }).toEqual({ type, left: 0 });
          expect(await queuedJobs()).toBe(jobsBefore);
          // The second clear of this event must not remove the entries of the
          // next type before its own event.
          await secondClearsDone();
        }
      },
      300 * 1000
    );

    it("queues only the events of a write that have a subscriber", async () => {
      const eventBus = getContainer().resolve(Modules.EVENT_BUS) as any;
      const emitted: string[] = [];
      const record = (message: { name: string }) => {
        emitted.push(message.name);
      };
      await queueSettled();
      eventBus.addInterceptor(record);

      try {
        const jobsBefore = await queuedJobs();
        await api.post(
          `/admin/products/${store.fixtures.storefront.product_id}`,
          { title: `Queued events ${Date.now()}` },
          merchant
        );
        const cart = await store.createCart("buyer_a", buyerA);
        expect((await store.completeCart(cart.id, buyerA)).type).toBe("order");
        const jobs = (await queueSettled()) - jobsBefore;

        const subscribed = emitted.filter(
          (name) => (eventBus.eventToSubscribersMap.get(name) ?? []).length > 0
        );
        console.log(
          `Events of a product update and a cart completion: ${emitted.length}, queued: ${jobs}`
        );
        expect(emitted.length).toBeGreaterThan(subscribed.length);
        expect(jobs).toBe(subscribed.length);
      } finally {
        eventBus.removeInterceptor(record);
      }
    });

    it("serves each company its own price, also from the cache", async () => {
      await giveCompanyBItsOwnPrice();
      await secondClearsDone();
      expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));

      // Rename the product without an event. The next reads come from the
      // cache, so they keep the old title, and each buyer's entry keeps the
      // price of the buyer's company.
      const { title } = await readProduct();
      await cacheSettled();
      await dbConnection.raw("update product set title = ? where id = ?", [
        "Renamed without an event",
        store.fixtures.storefront.product_id,
      ]);
      for (const token of [undefined, buyerA, buyerB]) {
        expect((await readProduct(token)).title).toBe(title);
      }
      expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));
    });

    it("shows a product change at once", async () => {
      const { storefront } = store.fixtures;
      const before = await readProduct(buyerB);
      await cacheSettled();

      await api.post(
        `/admin/products/${storefront.product_id}`,
        { title: `${before.title} (renamed)` },
        merchant
      );

      const after = await eventually(
        () => readProduct(buyerB),
        (value) => value.title !== before.title
      );
      expect(after.title).toBe(`${before.title} (renamed)`);
      expect((await readProduct()).title).toBe(`${before.title} (renamed)`);
    });

    it("shows a price list price change at once", async () => {
      const { list } = await giveCompanyBItsOwnPrice();
      expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));
      await cacheSettled();

      const { storefront } = store.fixtures;
      const {
        data: { price_list: stored },
      } = await api.get(`/admin/price-lists/${list.id}?fields=id,*prices`, merchant);
      await api.post(
        `/admin/price-lists/${list.id}/prices/batch`,
        {
          update: [
            {
              id: stored.prices[0].id,
              variant_id: storefront.variant_id,
              currency_code: storefront.currency_code,
              amount: COMPANY_B_PRICE + 5,
            },
          ],
        },
        merchant
      );

      const after = await eventually(readPrices, (value) => value.buyerB !== COMPANY_B_PRICE);
      expect(after).toEqual(companyPrices(COMPANY_B_PRICE + 5));
    });

    it("shows the list price again when the company leaves the customer group", async () => {
      const { group } = await giveCompanyBItsOwnPrice();
      expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));
      await cacheSettled();

      await api.delete(
        `/admin/companies/${store.fixtures.companies.company_b.id}/customer-group/${group.id}`,
        merchant
      );

      const after = await eventually(
        readPrices,
        (value) => value.buyerB === store.fixtures.storefront.unit_price
      );
      expect(after).toEqual(companyPrices(store.fixtures.storefront.unit_price));
    });

    it("applies a changed spending limit to the next cart completion", async () => {
      const { companies, employees } = store.fixtures;
      const setLimit = (spending_limit: number) =>
        api.post(
          `/admin/companies/${companies.company_b.id}/employees/${employees.buyer_b.employee_id}`,
          { id: employees.buyer_b.employee_id, spending_limit },
          merchant
        );

      // A first completion fills the cart, region, variant and shipping
      // option entries of the cache.
      const first = await store.createCart("buyer_b", buyerB);
      expect((await store.completeCart(first.id, buyerB)).type).toBe("order");

      await setLimit(1);
      const second = await store.createCart("buyer_b", buyerB);
      const refused = await store.completeCart(second.id, buyerB).catch((error) => error);
      expect(refused.response?.status).toBe(400);
      expect(refused.response.data).toEqual(
        expect.objectContaining({
          type: "not_allowed",
          message: "Cart total exceeds spending limit",
        })
      );

      await setLimit(1_000_000);
      const completed = await api.post(
        `/store/carts/${second.id}/complete`,
        {},
        store.headers(buyerB)
      );
      expect(completed.data.type).toBe("order");
    });

    it("shows a price list price after its start date when the schedule pass runs", async () => {
      // The pass refreshes the search index too, so the index must be ready.
      expect(await waitForSearchIndexReady(getContainer(), "product")).toEqual("ready");
      const {
        rows: [{ now }],
      } = await dbConnection.raw("select now() as now");
      const startsAt = new Date(new Date(now).getTime() + SECOND_CLEAR_DELAY_MS + 4_000);
      await giveCompanyBItsOwnPrice({ starts_at: startsAt.toISOString() });
      await secondClearsDone();

      // The list has not started, so company B still gets the list price.
      const unitPrice = store.fixtures.storefront.unit_price;
      expect(await readPrices()).toEqual(companyPrices(unitPrice));

      await sleep(startsAt.getTime() - Date.now() + 1_000);
      // No event reports the start, so the cached entries are stale.
      expect(await readPrices()).toEqual(companyPrices(unitPrice));

      await refreshPriceListScheduleSearch(getContainer());
      expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));
    });

    describe("with a full cache server", () => {
      let maxmemory: string;

      beforeEach(async () => {
        maxmemory = ((await cache.config("GET", "maxmemory")) as string[])[1];
        // A limit below the used memory: every write that needs memory fails.
        await cache.config("SET", "maxmemory", "1");
      });

      afterEach(async () => {
        await cache.config("SET", "maxmemory", maxmemory);
      });

      it("still answers from PostgreSQL, with each company's price", async () => {
        expect(((await cache.config("GET", "maxmemory-policy")) as string[])[1]).toBe(
          "noeviction"
        );
        await expect(cache.set(`${CACHE_KEY_PREFIX}probe`, "x")).rejects.toThrow(/OOM/);

        await giveCompanyBItsOwnPrice();
        expect(await readPrices()).toEqual(companyPrices(COMPANY_B_PRICE));
        expect(await cacheKeys()).toEqual([]);

        // The shared Redis still takes session, event and lock writes.
        expect(await shared.set("caching-spec-probe", "ok", "EX", 60)).toBe("OK");
        await shared.del("caching-spec-probe");
      });
    });
  },
});
