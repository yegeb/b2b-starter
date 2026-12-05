import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import type {
  IInventoryService,
  ILockingModule,
} from "@medusajs/framework/types";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";

// The completion waits for the inventory lock: 5 s with the in-memory
// provider, 15 s with Redis (#255).
jest.setTimeout(180_000);

const passwords = generateDemoPasswords();

type StockProduct = { variantId: string; inventoryItemId: string };

type Response = { status: number; data: any };

/**
 * Cart completions for one inventory item under contention (#255).
 *
 * Medusa core reserves the inventory of a completed cart under a lock on each
 * inventory item. A completion that cannot get the lock in time must fail
 * with a retryable 409, never with 500, and must keep the cart open. The shop
 * must never sell more units than it stocks.
 */
medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let store: DemoStore;
    let buyer: string;
    let merchant: { headers: Record<string, string> };

    beforeAll(async () => {
      store = await seedDemoStore(api, getContainer(), passwords);
      buyer = await store.token("buyer_b");
      merchant = store.adminHeaders(await store.token("merchant"));
    });

    /**
     * Create a published product whose variant manages its inventory, allows
     * no backorder and has `units` units at the stock location of the
     * storefront sales channel. `loadtest/seed_fixtures.py --stock-units`
     * creates the product of the stock scenario in the same way.
     */
    const createStockProduct = async (
      handle: string,
      units: number
    ): Promise<StockProduct> => {
      const { sales_channel_id, currency_code, unit_price } =
        store.fixtures.storefront;
      const [location] = (
        await api.get(
          `/admin/stock-locations?sales_channel_id=${sales_channel_id}&fields=id`,
          merchant
        )
      ).data.stock_locations;
      const options = (
        await api.get(
          `/admin/shipping-options?stock_location_id=${location.id}&fields=id,shipping_profile_id`,
          merchant
        )
      ).data.shipping_options;
      const sku = handle.toUpperCase();
      const product = (
        await api.post(
          "/admin/products",
          {
            title: handle,
            handle,
            status: "published",
            shipping_profile_id: options[0].shipping_profile_id,
            sales_channels: [{ id: sales_channel_id }],
            options: [{ title: "Default", values: ["Default"] }],
            variants: [
              {
                title: "Default",
                sku,
                manage_inventory: true,
                allow_backorder: false,
                options: { Default: "Default" },
                prices: [{ currency_code, amount: unit_price }],
              },
            ],
          },
          merchant
        )
      ).data.product;
      const [item] = (
        await api.get(`/admin/inventory-items?sku=${sku}&fields=id`, merchant)
      ).data.inventory_items;
      await api.post(
        `/admin/inventory-items/${item.id}/location-levels`,
        { location_id: location.id, stocked_quantity: units },
        merchant
      );
      return { variantId: product.variants[0].id, inventoryItemId: item.id };
    };

    const openCart = async (stock: StockProduct) => {
      const cart = await store.createCart("buyer_b", buyer, stock.variantId);
      await store.prepareCheckout(cart.id, buyer);
      return cart.id;
    };

    const complete = (cartId: string): Promise<Response> =>
      api
        .post(`/store/carts/${cartId}/complete`, {}, store.headers(buyer))
        .catch((error) => error.response);

    /** Complete like a client that retries a 409 after a short pause. */
    const completeRetryingConflicts = async (
      cartId: string
    ): Promise<Response> => {
      for (let attempt = 1; ; attempt++) {
        const response = await complete(cartId);
        if (response.status !== 409 || attempt === 5) {
          return response;
        }
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    };

    const describeCompletion = ({ status, data }: Response) => {
      if (status === 200 && data.type === "order") {
        return "order";
      }
      if (status === 400 && /inventory|stock/i.test(data.message ?? "")) {
        return "sold out";
      }
      return `${status} ${data.type ?? ""} ${data.message ?? ""}`.trim();
    };

    /** The stocked and reserved units and the reservations of an item. */
    const stockOf = async ({ inventoryItemId }: StockProduct) => {
      const inventory = getContainer().resolve<IInventoryService>(
        Modules.INVENTORY
      );
      const [level] = await inventory.listInventoryLevels({
        inventory_item_id: inventoryItemId,
      });
      const reservations = await inventory.listReservationItems({
        inventory_item_id: inventoryItemId,
      });
      return {
        stocked: Number(level.stocked_quantity),
        reserved: Number(level.reserved_quantity),
        reservations: reservations.length,
      };
    };

    /** The units of `variantId` in all orders. */
    const unitsSold = async ({ variantId }: StockProduct) => {
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const { data: orders } = await query.graph({
        entity: "order",
        fields: ["id", "items.variant_id", "items.quantity"],
      });
      return orders
        .flatMap((order) => order.items ?? [])
        .filter((item) => item?.variant_id === variantId)
        .reduce((units, item) => units + Number(item!.quantity), 0);
    };

    it("answers a retryable 409 when the inventory lock stays busy, and the retry places the order", async () => {
      const stock = await createStockProduct("stock-contention-busy", 1);
      const cartId = await openCart(stock);
      const locking = getContainer().resolve<ILockingModule>(Modules.LOCKING);
      const holder = { ownerId: "stock-contention-holder" };

      // Another reservation holds the item for longer than the completion waits.
      await locking.acquire(stock.inventoryItemId, { ...holder, expire: 120 });
      let refused: Response;
      try {
        refused = await complete(cartId);
      } finally {
        await locking.release(stock.inventoryItemId, holder);
      }

      expect(refused.status).toBe(409);
      expect(refused.data).toEqual({
        code: "invalid_state_error",
        type: "conflict",
        message: expect.stringMatching(/retry/),
      });
      const cart = (
        await api.get(`/store/carts/${cartId}`, store.headers(buyer))
      ).data.cart;
      expect(cart.completed_at).toBeNull();
      expect(await stockOf(stock)).toEqual({
        stocked: 1,
        reserved: 0,
        reservations: 0,
      });
      expect(await unitsSold(stock)).toBe(0);

      const retried = await complete(cartId);

      expect(describeCompletion(retried)).toBe("order");
      expect(await stockOf(stock)).toEqual({
        stocked: 1,
        reserved: 1,
        reservations: 1,
      });
      expect(await unitsSold(stock)).toBe(1);
    });

    it("sells no more units than the stock when buyers complete at the same time", async () => {
      const units = 3;
      const buyers = 10;
      const stock = await createStockProduct("stock-contention-race", units);
      const carts: string[] = [];
      for (let index = 0; index < buyers; index++) {
        carts.push(await openCart(stock));
      }

      const outcomes = (
        await Promise.all(carts.map(completeRetryingConflicts))
      ).map(describeCompletion);

      expect(outcomes.sort()).toEqual([
        ...Array(units).fill("order"),
        ...Array(buyers - units).fill("sold out"),
      ]);
      expect(await stockOf(stock)).toEqual({
        stocked: units,
        reserved: units,
        reservations: units,
      });
      expect(await unitsSold(stock)).toBe(units);
    });
  },
});
