import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";

jest.setTimeout(180_000);

const passwords = generateDemoPasswords();

/**
 * The validate hook of the cart completion (src/workflows/hooks/
 * validate-cart-completion.ts) refuses a cart that waits for approval and a
 * cart whose total exceeds the employee's spending limit. It reads the cart
 * total only for an employee with a spending limit (#313), so these cases
 * cover both paths.
 *
 * The storefront runs the same check before checkout. It reads the date and
 * total of each order of the signed-in customer from GET /store/customers/me.
 */
medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let store: DemoStore;
    let adminToken: string;

    const setSpendingLimit = async (
      account: "buyer_a" | "buyer_b",
      spendingLimit: number
    ) => {
      const employee = store.fixtures.employees[account];
      const company =
        store.fixtures.companies[
          account === "buyer_a" ? "company_a" : "company_b"
        ];

      await api.post(
        `/admin/companies/${company.id}/employees/${employee.employee_id}`,
        { id: employee.employee_id, spending_limit: spendingLimit },
        store.adminHeaders(adminToken)
      );
    };

    const expectRefused = async (
      cartId: string,
      token: string,
      message: string
    ) => {
      const error = await api
        .post(`/store/carts/${cartId}/complete`, {}, store.headers(token))
        .catch((e) => e);

      expect(error.response?.status).toEqual(400);
      expect(error.response.data).toEqual(
        expect.objectContaining({ type: "not_allowed", message })
      );
    };

    beforeAll(async () => {
      store = await seedDemoStore(api, getContainer(), passwords);
    });

    beforeEach(async () => {
      adminToken = await store.token("merchant");
    });

    it("completes the cart of an employee without a spending limit", async () => {
      await setSpendingLimit("buyer_b", 0);
      const token = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", token);

      const completion = await store.completeCart(cart.id, token);

      expect(completion.type).toBe("order");
      expect(completion.order.total).toBeGreaterThan(0);
    });

    it("completes a cart whose total is within the spending limit", async () => {
      const token = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", token);
      await store.prepareCheckout(cart.id, token);
      const {
        data: { cart: prepared },
      } = await api.get(
        `/store/carts/${cart.id}?fields=total`,
        store.headers(token)
      );
      await setSpendingLimit("buyer_b", prepared.total);

      const completion = (
        await api.post(
          `/store/carts/${cart.id}/complete`,
          {},
          store.headers(token)
        )
      ).data;

      expect(completion.type).toBe("order");
      expect(completion.order.total).toEqual(prepared.total);
    });

    it("refuses a cart whose total exceeds the spending limit", async () => {
      const token = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", token);
      await store.prepareCheckout(cart.id, token);
      const {
        data: { cart: prepared },
      } = await api.get(
        `/store/carts/${cart.id}?fields=total`,
        store.headers(token)
      );
      await setSpendingLimit("buyer_b", prepared.total - 1);

      await expectRefused(cart.id, token, "Cart total exceeds spending limit");
    });

    it("returns the date and total of each order for the storefront's check", async () => {
      await setSpendingLimit("buyer_b", 0);
      const token = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", token);
      const completion = await store.completeCart(cart.id, token);
      expect(completion.type).toBe("order");

      const read = async (fields: string) =>
        (
          await api.get(
            `/store/customers/me?fields=${encodeURIComponent(fields)}`,
            store.headers(token)
          )
        ).data.customer;

      const narrow = await read(
        "*employee, orders.id, orders.created_at, orders.total"
      );
      const wide = await read("*employee, *orders");

      expect(narrow.employee).toEqual(wide.employee);
      expect(narrow.orders.length).toBeGreaterThan(0);
      const dateAndTotal = (orders: any[]) =>
        orders
          .map(({ id, created_at, total }) => ({ id, created_at, total }))
          .sort((a, b) => a.id.localeCompare(b.id));

      expect(dateAndTotal(narrow.orders)).toEqual(dateAndTotal(wide.orders));
      expect(dateAndTotal(narrow.orders)).toEqual(
        expect.arrayContaining([
          {
            id: completion.order.id,
            created_at: expect.any(String),
            total: completion.order.total,
          },
        ])
      );
      // Only the selected fields and the link key, not every order field.
      for (const order of narrow.orders) {
        expect(Object.keys(order).sort()).toEqual([
          "created_at",
          "customer_id",
          "id",
          "total",
        ]);
      }
    });

    it("refuses a cart that waits for approval", async () => {
      const token = await store.token("buyer_a");
      const cart = await store.createCart("buyer_a", token);
      await store.prepareCheckout(cart.id, token);
      await api.post(
        `/store/carts/${cart.id}/approvals`,
        {},
        store.headers(token)
      );

      await expectRefused(cart.id, token, "Cart is pending approval");
    });
  },
});
