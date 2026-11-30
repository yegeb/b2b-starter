import { upsertVariantPricesWorkflow } from "@medusajs/medusa/core-flows";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { adminHeaders, createAdminUser } from "../../utils/admin";
import {
  findProductHit,
  ProductSearchHit,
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
  Each test changes the catalog through the route or workflow that a merchant
  or an integration uses. Then it searches through `POST /store/search`, the
  route that the storefront calls, until the product hit shows the change.

  The suite runs with the local event bus, and with the Redis event bus when
  REDIS_URL is set. Reading the search result works with both.
*/

const PRODUCT_TITLE = "Quartz Desk Lamp";
const ORIGINAL_USD = 100;

medusaIntegrationTestRunner({
  env: {},
  testSuite: ({ api, getContainer }) => {
    let storeHeaders, salesChannel, product, variant;

    const readHit = (headers = storeHeaders) =>
      findProductHit(api, headers, PRODUCT_TITLE, product.id);

    const waitForHit = (
      accept: (hit: ProductSearchHit | undefined) => boolean,
      headers = storeHeaders
    ) => waitForValue(() => readHit(headers), accept);

    const waitForUsdPrice = (amount: number) =>
      waitForHit((hit) => hit?.min_price_usd === amount);

    const storeHeadersForNewChannel = async (name: string) => {
      const channel = await salesChannelSeeder({
        api,
        adminHeaders,
        data: { name },
      });
      const key = await generatePublishableKey(getContainer());
      await api.post(
        `/admin/api-keys/${key.id}/sales-channels`,
        { add: [channel.id] },
        adminHeaders
      );

      return { channel, headers: generateStoreHeaders({ publishableKey: key }) };
    };

    const createSalePriceList = async (data: Record<string, unknown> = {}) =>
      (
        await api.post(
          "/admin/price-lists",
          {
            title: "Winter sale",
            description: "Lower desk lamp prices",
            type: "sale",
            status: "active",
            prices: [
              { variant_id: variant.id, currency_code: "usd", amount: 60 },
            ],
            ...data,
          },
          adminHeaders
        )
      ).data.price_list;

    beforeAll(async () => {
      expect(describeRuntimeProviders(getContainer()).eventBus.service).toBe(
        process.env.REDIS_URL ? "RedisEventBusService" : "LocalEventBusService"
      );
      expect(await waitForSearchIndexReady(getContainer(), "product")).toEqual(
        "ready"
      );
    });

    beforeEach(async () => {
      await createAdminUser(adminHeaders, getContainer(), api);

      const store = await storeHeadersForNewChannel("Search channel");
      salesChannel = store.channel;
      storeHeaders = store.headers;

      product = await productSeeder({
        api,
        adminHeaders,
        data: {
          title: PRODUCT_TITLE,
          handle: "quartz-desk-lamp",
          sales_channels: [{ id: salesChannel.id }],
          variants: [
            {
              title: "Quartz Desk Lamp",
              sku: "quartz-desk-lamp",
              manage_inventory: false,
              prices: [{ currency_code: "usd", amount: ORIGINAL_USD }],
              options: { size: "large", color: "green" },
            },
          ],
        },
      });
      variant = product.variants[0];

      expect(await waitForUsdPrice(ORIGINAL_USD)).toEqual(
        expect.objectContaining({
          id: product.id,
          min_price_usd: ORIGINAL_USD,
          on_sale_usd: false,
        })
      );
    });

    describe("price lists", () => {
      it("shows the sale price after the merchant creates an active price list", async () => {
        await createSalePriceList();

        expect(await waitForUsdPrice(60)).toEqual(
          expect.objectContaining({
            min_price_usd: 60,
            max_price_usd: 60,
            original_price_usd: ORIGINAL_USD,
            on_sale_usd: true,
          })
        );
      });

      it("restores the original price after the merchant changes the price list to draft", async () => {
        const priceList = await createSalePriceList();
        expect((await waitForUsdPrice(60))?.min_price_usd).toEqual(60);

        await api.post(
          `/admin/price-lists/${priceList.id}`,
          { status: "draft" },
          adminHeaders
        );

        expect(await waitForUsdPrice(ORIGINAL_USD)).toEqual(
          expect.objectContaining({
            min_price_usd: ORIGINAL_USD,
            on_sale_usd: false,
          })
        );
      });

      it("follows prices that the merchant adds, changes and removes in a batch", async () => {
        const priceList = await createSalePriceList({ prices: [] });
        const batch = (body: Record<string, unknown>) =>
          api.post(
            `/admin/price-lists/${priceList.id}/prices/batch`,
            body,
            adminHeaders
          );

        const {
          data: {
            created: [price],
          },
        } = await batch({
          create: [
            { variant_id: variant.id, currency_code: "usd", amount: 70 },
          ],
        });
        expect((await waitForUsdPrice(70))?.min_price_usd).toEqual(70);

        await batch({
          update: [
            {
              id: price.id,
              variant_id: variant.id,
              currency_code: "usd",
              amount: 65,
            },
          ],
        });
        expect((await waitForUsdPrice(65))?.min_price_usd).toEqual(65);

        await batch({ delete: [price.id] });
        expect(await waitForUsdPrice(ORIGINAL_USD)).toEqual(
          expect.objectContaining({
            min_price_usd: ORIGINAL_USD,
            on_sale_usd: false,
          })
        );
      });

      it("restores the original price after the merchant deletes the price list", async () => {
        const priceList = await createSalePriceList();
        expect((await waitForUsdPrice(60))?.min_price_usd).toEqual(60);

        await api.delete(`/admin/price-lists/${priceList.id}`, adminHeaders);

        expect(await waitForUsdPrice(ORIGINAL_USD)).toEqual(
          expect.objectContaining({
            min_price_usd: ORIGINAL_USD,
            on_sale_usd: false,
          })
        );
      });
    });

    describe("catalog workflows", () => {
      it("adds and removes the product in a sales channel search (linkProductsToSalesChannelWorkflow)", async () => {
        const other = await storeHeadersForNewChannel("Second channel");
        expect(await readHit(other.headers)).toBeUndefined();

        await api.post(
          `/admin/sales-channels/${other.channel.id}/products`,
          { add: [product.id] },
          adminHeaders
        );
        expect(
          await waitForHit((hit) => hit !== undefined, other.headers)
        ).toEqual(expect.objectContaining({ id: product.id }));

        await api.post(
          `/admin/sales-channels/${other.channel.id}/products`,
          { remove: [product.id] },
          adminHeaders
        );
        expect(
          await waitForHit((hit) => hit === undefined, other.headers)
        ).toBeUndefined();
        expect(await readHit()).toEqual(
          expect.objectContaining({ id: product.id })
        );
      });

      it("adds and removes the category of the product (batchLinkProductsToCategoryWorkflow)", async () => {
        const {
          data: { product_category: category },
        } = await api.post(
          "/admin/product-categories",
          { name: "Desk Lighting", is_active: true },
          adminHeaders
        );
        const linkProducts = (body: Record<string, unknown>) =>
          api.post(
            `/admin/product-categories/${category.id}/products`,
            body,
            adminHeaders
          );

        await linkProducts({ add: [product.id] });
        expect(
          await waitForHit(
            (hit) => hit?.category?.includes("Desk Lighting") === true
          )
        ).toEqual(expect.objectContaining({ category: ["Desk Lighting"] }));

        await linkProducts({ remove: [product.id] });
        expect(
          await waitForHit((hit) => hit?.category?.length === 0)
        ).toEqual(expect.objectContaining({ category: [] }));
      });

      it("shows variant prices that upsertVariantPricesWorkflow writes when called directly", async () => {
        await upsertVariantPricesWorkflow(getContainer()).run({
          input: {
            variantPrices: [
              {
                variant_id: variant.id,
                product_id: product.id,
                prices: [{ currency_code: "usd", amount: 80 }],
              },
            ],
            previousVariantIds: [variant.id],
          },
        });

        expect(await waitForUsdPrice(80)).toEqual(
          expect.objectContaining({
            min_price_usd: 80,
            original_price_usd: 80,
            on_sale_usd: false,
          })
        );
      });
    });
  },
});
