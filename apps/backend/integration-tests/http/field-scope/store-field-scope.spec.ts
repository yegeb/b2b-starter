import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  adminHeaders,
  createAdminUser,
  createStoreUser,
} from "../../utils/admin";
import {
  cartSeeder,
  companySeeder,
  employeeSeeder,
  productSeeder,
  regionSeeder,
  salesChannelSeeder,
} from "../../utils/seeder";
import {
  generatePublishableKey,
  generateStoreHeaders,
} from "../../utils/store";

jest.setTimeout(120 * 1000);

/*
  Store routes that read records through `query.graph` accept a `fields`
  query. Each route must return only the fields that the storefront reads.
  A requested relation outside that list must not reach other records of the
  company: the carts of colleagues, or the addresses of other employees.

  Company A has an admin, a buyer and a colleague. The admin has a private
  address. The colleague has a cart that is linked to the company.
*/

const PRIVATE_ADDRESS = "1 Private Street";
const PRIVATE_NOTE = "not for colleagues";

/** The fields that the storefront requests for the company pages. */
const STOREFRONT_COMPANY_FIELDS = [
  "+spending_limit_reset_frequency",
  "+employees.customer.id",
  "+employees.customer.email",
  "+employees.customer.first_name",
  "+employees.customer.last_name",
  "+employees.customer.phone",
  "*approval_settings",
].join(",");

/** The customer fields of a colleague that a company response may return. */
const COLLEAGUE_CUSTOMER_FIELDS = [
  "email",
  "first_name",
  "id",
  "last_name",
  "phone",
];

type StoreHeaders = { headers: Record<string, string> };

medusaIntegrationTestRunner({
  env: {},
  testSuite: ({ api, getContainer }) => {
    let publishableKey,
      region,
      salesChannel,
      variantId: string,
      companyA,
      admin,
      buyer,
      colleague;

    const storeActor = async (email: string) => {
      const actor = await createStoreUser({
        api,
        storeHeaders: generateStoreHeaders({ publishableKey }),
        email,
      });
      const headers: StoreHeaders = generateStoreHeaders({ publishableKey });
      headers.headers["Authorization"] = `Bearer ${actor.token}`;
      return { customer: actor.customer, headers, email };
    };

    const createCompanyCart = async (actor: {
      headers: StoreHeaders;
      email: string;
    }) =>
      cartSeeder({
        api,
        storeHeaders: actor.headers,
        data: {
          region_id: region.id,
          sales_channel_id: salesChannel.id,
          email: actor.email,
          metadata: { company_id: companyA.id },
          items: [{ quantity: 1, variant_id: variantId }],
        },
      });

    /** Fails when a response holds data of another record of the company. */
    const expectNoCompanyPivot = (company: Record<string, any>) => {
      expect(company).not.toHaveProperty("carts");
      for (const employee of company.employees ?? []) {
        expect(employee.customer ?? {}).not.toHaveProperty("addresses");
        expect(employee.customer ?? {}).not.toHaveProperty("metadata");
        for (const field of Object.keys(employee.customer ?? {})) {
          expect(COLLEAGUE_CUSTOMER_FIELDS).toContain(field);
        }
      }
      expect(JSON.stringify(company)).not.toContain(PRIVATE_ADDRESS);
      expect(JSON.stringify(company)).not.toContain(PRIVATE_NOTE);
    };

    beforeEach(async () => {
      const container = getContainer();
      await createAdminUser(adminHeaders, container, api);
      publishableKey = await generatePublishableKey(container);

      region = await regionSeeder({ api, adminHeaders, data: {} });
      salesChannel = await salesChannelSeeder({ api, adminHeaders, data: {} });
      const product = await productSeeder({
        api,
        adminHeaders,
        data: { sales_channels: [{ id: salesChannel.id }] },
      });
      variantId = product.variants[0].id;
      await api.post(
        `/admin/api-keys/${publishableKey.id}/sales-channels`,
        { add: [salesChannel.id] },
        adminHeaders
      );

      companyA = await companySeeder({
        api,
        adminHeaders,
        data: { name: "Company A", email: "a@company-a.test" },
      });
      admin = await storeActor("admin@company-a.test");
      buyer = await storeActor("buyer@company-a.test");
      colleague = await storeActor("colleague@company-a.test");
      for (const [actor, isAdmin] of [
        [admin, true],
        [buyer, false],
        [colleague, false],
      ] as const) {
        await employeeSeeder({
          api,
          adminHeaders,
          companyId: companyA.id,
          data: { customer_id: actor.customer.id, is_admin: isAdmin },
        });
      }

      await api.post(
        "/store/customers/me/addresses",
        {
          first_name: "Admin",
          last_name: "A",
          address_1: PRIVATE_ADDRESS,
          city: "Istanbul",
          country_code: "tr",
          postal_code: "34000",
        },
        admin.headers
      );
      await api.post(
        "/store/customers/me",
        { metadata: { internal_note: PRIVATE_NOTE } },
        admin.headers
      );
      await createCompanyCart(colleague);
    });

    describe("company routes", () => {
      const companyPivotFields = [
        "*carts",
        "*employees.customer",
        "+employees.customer.addresses.address_1",
        "+employees.customer.metadata",
      ].join(",");

      it("returns the fields that the storefront reads", async () => {
        const {
          data: { company },
        } = await api.get(
          `/store/companies/${companyA.id}?fields=${STOREFRONT_COMPANY_FIELDS}`,
          buyer.headers
        );

        expect(company).toEqual(
          expect.objectContaining({
            id: companyA.id,
            name: "Company A",
            spending_limit_reset_frequency: expect.any(String),
            approval_settings: expect.objectContaining({
              requires_admin_approval: false,
            }),
          })
        );
        expect(
          company.employees.map(({ customer }) => customer.email).sort()
        ).toEqual([admin.email, buyer.email, colleague.email].sort());
        for (const { customer } of company.employees) {
          expect(Object.keys(customer).sort()).toEqual(
            COLLEAGUE_CUSTOMER_FIELDS
          );
        }
        expectNoCompanyPivot(company);
      });

      it("drops other relations from GET /store/companies/:id", async () => {
        const {
          data: { company },
        } = await api.get(
          `/store/companies/${companyA.id}?fields=${companyPivotFields}`,
          buyer.headers
        );

        expect(company.id).toEqual(companyA.id);
        expectNoCompanyPivot(company);
      });

      it("drops other relations from POST /store/companies/:id", async () => {
        const {
          data: { company },
        } = await api.post(
          `/store/companies/${companyA.id}?fields=${companyPivotFields}`,
          { name: "Company A Renamed" },
          admin.headers
        );

        expect(company).toEqual(
          expect.objectContaining({ id: companyA.id, name: "Company A Renamed" })
        );
        expectNoCompanyPivot(company);
      });

      it("drops other relations from POST /store/companies", async () => {
        const newcomer = await storeActor("newcomer@company-c.test");

        const {
          data: {
            companies: [company],
          },
        } = await api.post(
          `/store/companies?fields=${companyPivotFields}`,
          {
            name: "Company C",
            email: "c@company-c.test",
            currency_code: "usd",
          },
          newcomer.headers
        );

        expect(company.name).toEqual("Company C");
        expectNoCompanyPivot(company);
      });
    });

    describe("quote routes", () => {
      // The cart of a quote links to the company, and the company links to
      // every cart and employee of the company. Medusa limits a store field
      // to 3 relations, which these paths respect.
      const quotePivotFields = [
        "*cart.company.carts",
        "*cart.company.employees",
      ].join(",");
      let quote;

      /** The quote keeps the buyer's own company, without pivots. */
      const expectQuoteWithoutPivot = (value: Record<string, any>) => {
        expect(value.customer.employee.company).toEqual(
          expect.objectContaining({ id: companyA.id, name: "Company A" })
        );
        expectNoCompanyPivot(value.customer.employee.company);
        expect(value.cart).toEqual({ id: expect.any(String) });
        expect(JSON.stringify(value)).not.toContain(colleague.email);
      };

      beforeEach(async () => {
        const cart = await createCompanyCart(buyer);
        quote = (
          await api.post("/store/quotes", { cart_id: cart.id }, buyer.headers)
        ).data.quote;
      });

      it("drops other relations from POST /store/quotes", async () => {
        const cart = await createCompanyCart(buyer);

        const {
          data: { quote: created },
        } = await api.post(
          `/store/quotes?fields=${quotePivotFields}`,
          { cart_id: cart.id },
          buyer.headers
        );

        expectQuoteWithoutPivot(created);
      });

      it("drops other relations from GET /store/quotes, sorted as the storefront sorts", async () => {
        const {
          data: { quotes },
        } = await api.get(
          `/store/quotes?order=-created_at&fields=${quotePivotFields}`,
          buyer.headers
        );

        expect(quotes.map(({ id }) => id)).toEqual([quote.id]);
        quotes.forEach(expectQuoteWithoutPivot);
      });

      it("drops other relations from GET /store/quotes/:id", async () => {
        const {
          data: { quote: retrieved },
        } = await api.get(
          `/store/quotes/${quote.id}?fields=${quotePivotFields}`,
          buyer.headers
        );

        expect(retrieved.id).toEqual(quote.id);
        expectQuoteWithoutPivot(retrieved);
      });

      it("drops other relations from GET /store/quotes/:id/preview", async () => {
        const {
          data: { quote: preview },
        } = await api.get(
          `/store/quotes/${quote.id}/preview?fields=${quotePivotFields}`,
          buyer.headers
        );

        expect(preview.order_preview).toBeDefined();
        expectQuoteWithoutPivot(preview);
      });

      it("drops other relations from POST /store/quotes/:id/messages", async () => {
        const {
          data: { quote: withMessage },
        } = await api.post(
          `/store/quotes/${quote.id}/messages?fields=${quotePivotFields}`,
          { text: "Can you lower the price?" },
          buyer.headers
        );

        expect(withMessage.messages).toEqual([
          expect.objectContaining({ text: "Can you lower the price?" }),
        ]);
        expectQuoteWithoutPivot(withMessage);
      });
    });

    describe("POST /store/carts/:id/line-items/bulk", () => {
      it("returns the cart without other relations of its company", async () => {
        const cart = await createCompanyCart(buyer);

        const {
          data: { cart: updated },
        } = await api.post(
          `/store/carts/${cart.id}/line-items/bulk?fields=*company.carts,*company.employees,+company.employees.customer.addresses.address_1`,
          { line_items: [{ variant_id: variantId, quantity: 2 }] },
          buyer.headers
        );

        expectNoCompanyPivot(updated.company);
        expect(updated.company).not.toHaveProperty("employees");
        expect(JSON.stringify(updated)).not.toContain(colleague.email);
        expect(updated).toEqual(
          expect.objectContaining({
            id: cart.id,
            company: expect.objectContaining({ id: companyA.id }),
          })
        );
        expect(
          updated.items.reduce((total, item) => total + item.quantity, 0)
        ).toEqual(3);
      });
    });
  },
});
