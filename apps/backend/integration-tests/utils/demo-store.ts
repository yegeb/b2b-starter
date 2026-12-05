import { randomBytes } from "node:crypto";
import {
  ContainerRegistrationKeys,
  Modules,
  PUBLISHABLE_KEY_HEADER,
} from "@medusajs/framework/utils";
import type { MedusaContainer } from "@medusajs/framework/types";
import { TestEventUtils } from "@medusajs/test-utils";
import initialDataSeed from "../../src/migration-scripts/initial-data-seed";
import {
  createDemoFixtures,
  DEMO_EMAILS,
  DEMO_PAYMENT_PROVIDER_ID,
  DemoAccountKey,
  DemoFixtures,
} from "../../src/scripts/demo-fixtures";

/**
 * Store journeys on the seeded demo catalog, shared by the HTTP suites that
 * drive real approval, quote and checkout requests.
 *
 * Every password is generated when the suite loads. No value is stored.
 */

type Api = {
  get: (url: string, config?: any) => Promise<any>;
  post: (url: string, body?: any, config?: any) => Promise<any>;
};

export const generateDemoPasswords = (): Record<DemoAccountKey, string> =>
  Object.fromEntries(
    (["merchant", "buyer_a", "approver_a", "buyer_b"] as DemoAccountKey[]).map(
      (key) => [key, randomBytes(24).toString("base64url")]
    )
  ) as Record<DemoAccountKey, string>;

export type DemoStore = {
  fixtures: DemoFixtures;
  token: (account: DemoAccountKey) => Promise<string>;
  headers: (token?: string) => { headers: Record<string, string> };
  adminHeaders: (token: string) => { headers: Record<string, string> };
  /** Creates a cart with one unit of the demo variant or of `variantId`. */
  createCart: (
    account: "buyer_a" | "buyer_b",
    token: string,
    variantId?: string
  ) => Promise<{ id: string }>;
  /** Adds shipping and a system payment session to the cart. */
  prepareCheckout: (cartId: string, token: string) => Promise<void>;
  /** Adds shipping and a system payment session, then completes the cart. */
  completeCart: (cartId: string, token: string) => Promise<any>;
};

/**
 * Seed the initial data and the demo accounts, and return request helpers.
 * Call it from `beforeAll`, so the data survives the per-test restore.
 */
export async function seedDemoStore(
  api: Api,
  container: MedusaContainer,
  passwords: Record<DemoAccountKey, string>
): Promise<DemoStore> {
  const eventBus = container.resolve(Modules.EVENT_BUS);
  // TestEventUtils wraps a local bus only. With Redis the seed finishes in the
  // worker of this process and the suites wait on their own sentinels.
  const seeded = process.env.REDIS_URL
    ? undefined
    : TestEventUtils.waitSubscribersExecution(
        "product-option.created",
        eventBus
      );
  await initialDataSeed({ container });
  if (seeded) await seeded;
  const fixtures = await createDemoFixtures(container, { passwords });
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const {
    data: [apiKey],
  } = await query.graph({
    entity: "api_key",
    fields: ["token"],
    filters: { id: fixtures.storefront.publishable_api_key_id },
  });
  const key = apiKey.token as string;

  const headers = (token?: string) => ({
    headers: {
      [PUBLISHABLE_KEY_HEADER]: key,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
  });
  const adminHeaders = (token: string) => ({
    headers: { authorization: `Bearer ${token}` },
  });
  const token = async (account: DemoAccountKey) =>
    (
      await api.post(
        `/auth/${account === "merchant" ? "user" : "customer"}/emailpass`,
        { email: DEMO_EMAILS[account], password: passwords[account] }
      )
    ).data.token as string;
  const createCart = async (
    account: "buyer_a" | "buyer_b",
    value: string,
    variantId = fixtures.storefront.variant_id
  ) => {
    const { storefront, companies } = fixtures;
    return (
      await api.post(
        "/store/carts",
        {
          region_id: storefront.region_id,
          sales_channel_id: storefront.sales_channel_id,
          email: DEMO_EMAILS[account],
          metadata: {
            company_id:
              companies[account === "buyer_a" ? "company_a" : "company_b"].id,
          },
          shipping_address: {
            first_name: "Buyer",
            last_name: "Example",
            address_1: "Demo Street 1",
            city: "Copenhagen",
            postal_code: "1050",
            country_code: "dk",
          },
          items: [{ variant_id: variantId, quantity: 1 }],
        },
        headers(value)
      )
    ).data.cart;
  };
  const prepareCheckout = async (cartId: string, value: string) => {
    const options = (
      await api.get(`/store/shipping-options?cart_id=${cartId}`, headers(value))
    ).data.shipping_options;
    await api.post(
      `/store/carts/${cartId}/shipping-methods`,
      { option_id: options[0].id },
      headers(value)
    );
    const collection = (
      await api.post(
        "/store/payment-collections",
        { cart_id: cartId },
        headers(value)
      )
    ).data.payment_collection;
    await api.post(
      `/store/payment-collections/${collection.id}/payment-sessions`,
      { provider_id: DEMO_PAYMENT_PROVIDER_ID },
      headers(value)
    );
  };
  const completeCart = async (cartId: string, value: string) => {
    await prepareCheckout(cartId, value);
    return (
      await api.post(`/store/carts/${cartId}/complete`, {}, headers(value))
    ).data;
  };

  return {
    fixtures,
    token,
    headers,
    adminHeaders,
    createCart,
    prepareCheckout,
    completeCart,
  };
}
