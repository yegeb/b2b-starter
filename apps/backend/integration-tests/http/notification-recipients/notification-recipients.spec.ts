import { randomBytes } from "node:crypto";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import type {
  IAuthModuleService,
  ICustomerModuleService,
  IEventBusModuleService,
  MedusaContainer,
} from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderWorkflowEvents,
} from "@medusajs/framework/utils";
import { createCustomerAccountWorkflow } from "@medusajs/medusa/core-flows";
import { APPROVAL_MODULE } from "../../../src/modules/approval";
import {
  approvalRequestedEventId,
  approvalRequestedIntents,
  orderPlacedEventId,
  PUBLICATION_MODULE,
  PublicationKind,
  PublicationModuleService,
} from "../../../src/modules/publication";
import { REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL } from "../../../src/modules/publication/legacy-notification-intents";
import { DEMO_EMAILS } from "../../../src/scripts/demo-fixtures";
import {
  ApprovalStatusType,
  IApprovalModuleService,
  ModuleCompanySpendingLimitResetFrequency,
} from "../../../src/types";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { updateApprovalSettingsWorkflow } from "../../../src/workflows/approval/workflows";
import { createCompaniesWorkflow } from "../../../src/workflows/company/workflows";
import { createEmployeesWorkflow } from "../../../src/workflows/employee/workflows";
import {
  ApprovalRoutingDetail,
  RECONCILIATION_OVERLAP_MS,
  reconcilePublicationIntentWorkflow,
  reconcilePublicationSources,
} from "../../../src/workflows/publication";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { sendQuote } from "../../utils/quotes";

jest.setTimeout(180_000);

/**
 * Notification recipients and templates (CMPE 48A task N1).
 *
 * The suite drives real approval, checkout and quote requests through the
 * store and admin APIs. It checks the rows that the worker staging paths
 * write: one envelope per resolved recipient, or one `unrouted` record.
 *
 * | Company   | Approval | Employees                                                   |
 * | --------- | -------- | ----------------------------------------------------------- |
 * | Company A | Admin    | Buyer A, Approver A (admin), N1 Admin A2 (admin), N1 Admin A3 (admin, no e-mail) |
 * | Company B | none     | Buyer B (admin)                                             |
 * | Company C | Admin    | N1 Buyer C, N1 Admin C (admin)                              |
 * | Company D | Admin    | N1 Buyer D. No admin.                                       |
 *
 * Every password is generated when the suite loads. No value is stored.
 */

const passwords = generateDemoPasswords();
const n1Password = () => randomBytes(24).toString("base64url");

const N1_EMAILS = {
  admin_a2: "n1-admin-a2@example.test",
  buyer_c: "n1-buyer-c@example.test",
  admin_c: "n1-admin-c@example.test",
  buyer_d: "n1-buyer-d@example.test",
};

type Row = {
  id: string;
  event_id: string;
  business_event_id: string;
  topic: string;
  kind: string;
  status: string;
  envelope: Record<string, any>;
  last_error: string | null;
  failed_at: Date | null;
};

const eventually = async <T>(
  check: () => Promise<T>,
  timeoutMs = 20_000
): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};

/** Waits until a spy has `count` calls and every call has settled. */
const settled = async (spy: jest.SpyInstance, count: number) => {
  await eventually(async () => {
    expect(spy).toHaveBeenCalledTimes(count);
  });
  await Promise.allSettled(spy.mock.results.map((result) => result.value));
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let publication: PublicationModuleService;
    let approvals: IApprovalModuleService;
    const accounts: Record<string, { password: string }> = {};
    const companies: Record<"c" | "d", string> = { c: "", d: "" };
    const customers: Record<string, string> = {};

    const rowsOf = async (businessEventId: string): Promise<Row[]> =>
      (await publication.listPublicationIntents(
        { business_event_id: businessEventId },
        { order: { event_id: "ASC" } }
      )) as unknown as Row[];
    const allRows = async (): Promise<Row[]> =>
      (await publication.listPublicationIntents(
        {},
        { order: { created_at: "ASC" } }
      )) as unknown as Row[];

    const createCompany = async (
      container: MedusaContainer,
      name: string,
      requiresAdminApproval: boolean
    ) => {
      const {
        result: [company],
      } = await createCompaniesWorkflow(container).run({
        input: [
          {
            name,
            email: `${name.toLowerCase().replace(/\s+/g, "-")}@example.test`,
            phone: "+45 00 00 00 48",
            address: null,
            city: "Copenhagen",
            state: null,
            zip: null,
            country: "dk",
            logo_url: null,
            currency_code: "eur",
            spending_limit_reset_frequency:
              ModuleCompanySpendingLimitResetFrequency.MONTHLY,
          },
        ],
      });
      const query = container.resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [stored],
      } = await query.graph({
        entity: "company",
        fields: ["id", "approval_settings.id"],
        filters: { id: company.id },
      });
      await updateApprovalSettingsWorkflow(container).run({
        input: {
          id: (stored as any).approval_settings.id,
          requires_admin_approval: requiresAdminApproval,
          requires_sales_manager_approval: false,
        },
      });
      return company.id as string;
    };

    /** A customer with a sign-in identity, so it can request approvals. */
    const createAccountEmployee = async (
      container: MedusaContainer,
      key: string,
      email: string,
      companyId: string,
      isAdmin: boolean
    ) => {
      const password = n1Password();
      const auth = container.resolve<IAuthModuleService>(Modules.AUTH);
      const { authIdentity } = await auth.register("emailpass", {
        body: { email, password },
      });
      const { result: customer } = await createCustomerAccountWorkflow(
        container
      ).run({
        input: {
          authIdentityId: authIdentity!.id,
          customerData: { email, first_name: "N1", last_name: key },
        },
      });
      await createEmployeesWorkflow(container).run({
        input: {
          customerId: customer.id,
          employeeData: {
            customer_id: customer.id,
            company_id: companyId,
            is_admin: isAdmin,
            spending_limit: 1000,
          },
        },
      });
      accounts[key] = { password };
      customers[key] = customer.id;
      return customer.id;
    };

    /** A customer without a sign-in identity, as an admin who only receives. */
    const createRecipientEmployee = async (
      container: MedusaContainer,
      key: string,
      email: string | null,
      companyId: string
    ) => {
      const customerModule = container.resolve<ICustomerModuleService>(
        Modules.CUSTOMER
      );
      const [customer] = await customerModule.createCustomers([
        { email, first_name: "N1", last_name: key },
      ]);
      await createEmployeesWorkflow(container).run({
        input: {
          customerId: customer.id,
          employeeData: {
            customer_id: customer.id,
            company_id: companyId,
            is_admin: true,
            spending_limit: 1000,
          },
        },
      });
      customers[key] = customer.id;
      return customer.id;
    };

    const token = async (key: string, email: string) =>
      (
        await api.post("/auth/customer/emailpass", {
          email,
          password: accounts[key].password,
        })
      ).data.token as string;

    const createCart = async (
      email: string,
      companyId: string,
      value: string
    ): Promise<{ id: string; total: number }> => {
      const { storefront } = store.fixtures;
      return (
        await api.post(
          "/store/carts",
          {
            region_id: storefront.region_id,
            sales_channel_id: storefront.sales_channel_id,
            email,
            metadata: { company_id: companyId },
            shipping_address: {
              first_name: "Buyer",
              last_name: "Example",
              address_1: "Demo Street 1",
              city: "Copenhagen",
              postal_code: "1050",
              country_code: "dk",
            },
            items: [{ variant_id: storefront.variant_id, quantity: 2 }],
          },
          store.headers(value)
        )
      ).data.cart;
    };

    const requestApproval = async (cartId: string, value: string) => {
      const response = await api.post(
        `/store/carts/${cartId}/approvals`,
        {},
        store.headers(value)
      );
      const [approval] = response.data.approvals as {
        id: string;
        type: string;
        created_at: string;
      }[];
      return approval;
    };

    /** The recipient view of one row, without the address. */
    const routing = (row: Row) => ({
      event_id: row.event_id,
      status: row.status,
      recipient_id: row.envelope.recipient?.id,
      role: row.envelope.recipient?.role,
      template: row.envelope.template,
    });

    beforeAll(async () => {
      const container = getContainer();
      const providers = describeRuntimeProviders(container);
      expect(providers.eventBus.service).toBe(
        process.env.REDIS_URL ? "RedisEventBusService" : "LocalEventBusService"
      );
      expect(providers.locking.defaultProvider).toBe(
        process.env.REDIS_URL ? "locking-redis" : "in-memory"
      );
      store = await seedDemoStore(api, container, passwords);
      const companyA = store.fixtures.companies.company_a.id;
      for (const [key, value] of Object.entries(store.fixtures.employees)) {
        customers[key] = value.customer_id;
      }

      await createRecipientEmployee(
        container,
        "admin_a2",
        N1_EMAILS.admin_a2,
        companyA
      );
      // An admin whose customer has no address is not a recipient.
      await createRecipientEmployee(container, "admin_a3", null, companyA);

      companies.c = await createCompany(container, "N1 Company C", true);
      await createAccountEmployee(
        container,
        "buyer_c",
        N1_EMAILS.buyer_c,
        companies.c,
        false
      );
      await createRecipientEmployee(
        container,
        "admin_c",
        N1_EMAILS.admin_c,
        companies.c
      );

      companies.d = await createCompany(container, "N1 Company D", true);
      await createAccountEmployee(
        container,
        "buyer_d",
        N1_EMAILS.buyer_d,
        companies.d,
        false
      );
    });

    beforeEach(() => {
      publication = getContainer().resolve(PUBLICATION_MODULE);
      approvals = getContainer().resolve(APPROVAL_MODULE);
    });

    it("stages one approval envelope per eligible admin in each of two companies and none for an unrelated company", async () => {
      const { companies: demo } = store.fixtures;
      const buyerA = await store.token("buyer_a");
      const cartA = await createCart(
        DEMO_EMAILS.buyer_a,
        demo.company_a.id,
        buyerA
      );
      expect(cartA.total).toBeGreaterThan(0);
      const approvalA = await requestApproval(cartA.id, buyerA);

      const buyerC = await token("buyer_c", N1_EMAILS.buyer_c);
      const cartC = await createCart(N1_EMAILS.buyer_c, companies.c, buyerC);
      const approvalC = await requestApproval(cartC.id, buyerC);

      const businessA = approvalRequestedEventId(approvalA.id);
      const rowsA = await rowsOf(businessA);
      const adminsA = [customers.approver_a, customers.admin_a2].sort();
      // Two eligible admins: Approver A and N1 Admin A2. Buyer A is not an
      // admin, and N1 Admin A3 has no address.
      expect(rowsA.map(routing)).toEqual(
        adminsA.map((id) => ({
          event_id: `${businessA}-to-${id}`,
          status: "pending",
          recipient_id: id,
          role: "company_admin",
          template: { type: "approval_request", version: 1 },
        }))
      );
      const [storedA] = await approvals.listApprovals({ id: approvalA.id });
      for (const row of rowsA) {
        expect(row).toEqual(
          expect.objectContaining({
            topic: "notifications",
            kind: PublicationKind.APPROVAL_REQUESTED,
            business_event_id: businessA,
            last_error: null,
          })
        );
        expect(row.envelope).toEqual({
          version: 1,
          event_id: row.event_id,
          kind: PublicationKind.APPROVAL_REQUESTED,
          business_event_id: businessA,
          approval_id: approvalA.id,
          cart_id: cartA.id,
          company_id: demo.company_a.id,
          recipient: {
            id: row.envelope.recipient.id,
            role: "company_admin",
            email:
              row.envelope.recipient.id === customers.approver_a
                ? DEMO_EMAILS.approver_a
                : N1_EMAILS.admin_a2,
          },
          template: { type: "approval_request", version: 1 },
          content: {
            company_name: demo.company_a.name,
            item_count: 2,
            total: String(cartA.total),
            currency_code: "eur",
          },
          occurred_at: new Date(
            (storedA as unknown as { created_at: Date }).created_at
          ).toISOString(),
        });
        // The event ID names IDs only.
        expect(row.event_id).not.toContain("@");
      }

      const businessC = approvalRequestedEventId(approvalC.id);
      const rowsC = await rowsOf(businessC);
      expect(rowsC.map(routing)).toEqual([
        {
          event_id: `${businessC}-to-${customers.admin_c}`,
          status: "pending",
          recipient_id: customers.admin_c,
          role: "company_admin",
          template: { type: "approval_request", version: 1 },
        },
      ]);
      expect(rowsC[0].envelope).toEqual(
        expect.objectContaining({
          company_id: companies.c,
          content: expect.objectContaining({ company_name: "N1 Company C" }),
          recipient: expect.objectContaining({ email: N1_EMAILS.admin_c }),
        })
      );

      // No row of either request reaches another company's employees, and
      // Company B, which has no approval request, receives nothing.
      const recipientsOf = (rows: Row[]) =>
        rows.map((row) => row.envelope.recipient?.id);
      expect(recipientsOf(rowsA)).not.toContain(customers.admin_c);
      expect(recipientsOf(rowsC)).not.toEqual(
        expect.arrayContaining([customers.approver_a])
      );
      const everyRecipient = (await allRows()).map(
        (row) => row.envelope.recipient?.id
      );
      expect(everyRecipient).not.toContain(customers.buyer_b);
      expect(everyRecipient).not.toContain(customers.buyer_a);
      expect(everyRecipient).not.toContain(customers.buyer_c);
      expect(
        (await allRows()).filter(
          (row) => row.envelope.company_id === demo.company_b.id
        )
      ).toEqual([]);
    });

    it("refuses a cart that names another company, so that company's admins receive nothing", async () => {
      const { companies: demo } = store.fixtures;
      const buyerC = await token("buyer_c", N1_EMAILS.buyer_c);
      const before = (await allRows()).map((row) => row.id);
      // Buyer C belongs to Company C and names Company A (#142, #150).
      const response = await createCart(
        N1_EMAILS.buyer_c,
        demo.company_a.id,
        buyerC
      ).catch((error) => error.response);
      expect(response.status).toBe(400);
      expect(response.data).toEqual({
        type: "not_allowed",
        message: "Only an employee of the company can create a cart for it",
      });
      expect((await allRows()).map((row) => row.id)).toEqual(before);
    });

    it("records a redacted routing failure when the company has no eligible admin", async () => {
      // Record the lines that the module logs, and still log them.
      type Logger = { error: (message: string, ...rest: unknown[]) => void };
      const service = publication as unknown as { logger_: Logger };
      const logger = service.logger_;
      const written: string[] = [];
      service.logger_ = Object.assign(Object.create(logger), {
        error: (message: string, ...rest: unknown[]) => {
          written.push(message);
          return logger.error(message, ...rest);
        },
      });
      const buyerD = await token("buyer_d", N1_EMAILS.buyer_d);
      const cartD = await createCart(N1_EMAILS.buyer_d, companies.d, buyerD);
      let approvalD: { id: string };
      try {
        approvalD = await requestApproval(cartD.id, buyerD);
      } finally {
        service.logger_ = logger;
      }
      const business = approvalRequestedEventId(approvalD.id);
      const rows = await rowsOf(business);
      expect(rows).toEqual([
        expect.objectContaining({
          event_id: business,
          business_event_id: business,
          status: "unrouted",
          last_error: `NO_RECIPIENT: ${ApprovalRoutingDetail.NO_ADMIN}`,
          failed_at: expect.any(Date),
        }),
      ]);
      // The record names IDs only, and no publisher can send it.
      expect(rows[0].envelope).toEqual({
        version: 1,
        event_id: business,
        kind: PublicationKind.APPROVAL_REQUESTED,
        business_event_id: business,
        approval_id: approvalD.id,
        cart_id: cartD.id,
        company_id: companies.d,
        occurred_at: expect.any(String),
      });
      expect(JSON.stringify(rows[0])).not.toContain("@");
      expect(written).toEqual([
        `Publication routing failed event_id=${business} reason=NO_RECIPIENT: ${ApprovalRoutingDetail.NO_ADMIN}`,
      ]);
      // No line of the request names an employee's address.
      for (const email of Object.values(N1_EMAILS)) {
        expect(written.join("")).not.toContain(email);
      }

      // The approval itself stays pending for review, and the routing
      // failure is terminal: no claim and no replay selects it.
      const [stored] = await approvals.listApprovals({ id: approvalD.id });
      expect(stored.status).toBe(ApprovalStatusType.PENDING);
      expect(
        await publication.claimPublicationIntents({
          owner: "n1-claim",
          limit: 100,
          leaseMs: 60_000,
        })
      ).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ event_id: business }),
        ])
      );
      await expect(
        publication.replayPublicationIntents({ eventIds: [business] })
      ).resolves.toEqual({ replayed: [], skipped: [business] });
      await expect(
        publication.replayPublicationIntents({ allFailed: true })
      ).resolves.toEqual(
        expect.objectContaining({
          replayed: expect.not.arrayContaining([
            expect.objectContaining({ event_id: business }),
          ]),
        })
      );
      expect((await rowsOf(business))[0].status).toBe("unrouted");

      // A pass reads the routing failure as decided.
      const stats = await reconcilePublicationSources(getContainer());
      expect(stats[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 0, unrouted: 0 })
      );
      expect(await rowsOf(business)).toHaveLength(1);
    });

    it("stages one order confirmation to the buyer at the committed order address", async () => {
      const buyerB = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", buyerB);
      const completed = await store.completeCart(cart.id, buyerB);
      expect(completed.type).toBe("order");
      const order = completed.order;
      expect(order.total).toBeGreaterThan(0);
      const business = orderPlacedEventId(order.id);
      const rows = await eventually(async () => {
        const found = await rowsOf(business);
        expect(found).toHaveLength(1);
        return found;
      });
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [committed],
      } = await query.graph({
        entity: "order",
        fields: ["id", "email", "customer_id", "display_id", "created_at"],
        filters: { id: order.id },
      });
      expect(committed.customer_id).toBe(customers.buyer_b);
      expect(rows.map(routing)).toEqual([
        {
          event_id: `${business}-to-${customers.buyer_b}`,
          status: "pending",
          recipient_id: customers.buyer_b,
          role: "buyer",
          template: { type: "order_confirmation", version: 1 },
        },
      ]);
      expect(rows[0].envelope).toEqual({
        version: 1,
        event_id: `${business}-to-${customers.buyer_b}`,
        kind: PublicationKind.ORDER_PLACED,
        business_event_id: business,
        order_id: order.id,
        cart_id: cart.id,
        recipient: {
          id: customers.buyer_b,
          role: "buyer",
          email: committed.email,
        },
        template: { type: "order_confirmation", version: 1 },
        content: {
          order_display_id: committed.display_id,
          item_count: 1,
          total: String(order.total),
          currency_code: "eur",
        },
        occurred_at: new Date(committed.created_at as Date).toISOString(),
      });
      expect(committed.email).toBe(DEMO_EMAILS.buyer_b);
      // No admin of the buyer's company receives the confirmation.
      expect(
        (await allRows())
          .filter((row) => row.kind === PublicationKind.ORDER_PLACED)
          .map((row) => row.envelope.recipient?.role)
      ).toEqual(["buyer"]);
    });

    it("stages nothing for a quote draft order, also after acceptance", async () => {
      const buyer = await store.token("buyer_a");
      const merchant = await store.token("merchant");
      const quoteCart = await store.createCart("buyer_a", buyer);
      const quote = (
        await api.post(
          "/store/quotes",
          { cart_id: quoteCart.id },
          store.headers(buyer)
        )
      ).data.quote;
      await sendQuote(api, quote.id, store.adminHeaders(merchant));
      const accepted = (
        await api.post(
          `/store/quotes/${quote.id}/accept?fields=+draft_order.is_draft_order`,
          {},
          store.headers(buyer)
        )
      ).data.quote;
      expect(accepted.draft_order.is_draft_order).toBe(false);

      await reconcilePublicationSources(getContainer());
      const { result } = await reconcilePublicationIntentWorkflow(
        getContainer()
      ).run({
        input: {
          source: PublicationKind.ORDER_PLACED,
          subject_id: quote.draft_order_id,
          lock_timeout_seconds: 30,
        },
      });
      expect(result).toEqual({ outcome: "ineligible" });
      expect(await rowsOf(orderPlacedEventId(quote.draft_order_id))).toEqual(
        []
      );
      expect(
        (await allRows()).filter(
          (row) => row.envelope.order_id === quote.draft_order_id
        )
      ).toEqual([]);
    });

    it("restages nothing for a decided business event, also after the recipients change", async () => {
      const buyerC = await token("buyer_c", N1_EMAILS.buyer_c);
      const cart = await createCart(N1_EMAILS.buyer_c, companies.c, buyerC);
      const approval = await requestApproval(cart.id, buyerC);
      const business = approvalRequestedEventId(approval.id);
      const first = await rowsOf(business);
      expect(first.map((row) => row.envelope.recipient.id)).toEqual([
        customers.admin_c,
      ]);

      // A second admin joins after the request. The recipient set of the
      // request stays the one that the first staging resolved.
      await createRecipientEmployee(
        getContainer(),
        "admin_c2",
        "n1-admin-c2@example.test",
        companies.c
      );
      const staging = jest.spyOn(publication, "stagePublicationIntents");
      try {
        const rerun = await reconcilePublicationIntentWorkflow(
          getContainer()
        ).run({
          input: {
            source: PublicationKind.APPROVAL_REQUESTED,
            subject_id: approval.id,
            lock_timeout_seconds: 30,
          },
        });
        expect(rerun.result).toEqual({
          outcome: "existing",
          business_event_id: business,
          staged_event_ids: [],
        });
        // The rerun resolved both admins and the store kept the first set.
        await expect(staging.mock.results[0].value).resolves.toEqual({
          staged: [],
          existing: [customers.admin_c, customers.admin_c2]
            .sort()
            .map((id) => `${business}-to-${id}`),
        });
      } finally {
        staging.mockRestore();
      }
      const passes = await Promise.all([
        reconcilePublicationSources(getContainer(), { lockTimeoutSeconds: 30 }),
        reconcilePublicationSources(getContainer(), { lockTimeoutSeconds: 30 }),
      ]);
      for (const stats of passes) {
        expect(stats[PublicationKind.APPROVAL_REQUESTED]).toEqual(
          expect.objectContaining({ staged: 0, unrouted: 0 })
        );
      }
      expect(await rowsOf(business)).toEqual(
        first.map((row) => expect.objectContaining({ id: row.id }))
      );

      // A redelivered order.placed event stages nothing new for the order.
      const buyerB = await store.token("buyer_b");
      const orderCart = await store.createCart("buyer_b", buyerB);
      const completed = await store.completeCart(orderCart.id, buyerB);
      const orderBusiness = orderPlacedEventId(completed.order.id);
      const placed = await eventually(async () => {
        const rows = await rowsOf(orderBusiness);
        expect(rows).toHaveLength(1);
        return rows;
      });
      const redelivery = jest.spyOn(publication, "stagePublicationIntents");
      try {
        const bus = getContainer().resolve<IEventBusModuleService>(
          Modules.EVENT_BUS
        );
        await bus.emit({
          name: OrderWorkflowEvents.PLACED,
          data: { id: completed.order.id },
        });
        await settled(redelivery, 1);
        await expect(redelivery.mock.results[0].value).resolves.toEqual({
          staged: [],
          existing: [placed[0].event_id],
        });
      } finally {
        redelivery.mockRestore();
      }
      expect(await rowsOf(orderBusiness)).toEqual([
        expect.objectContaining({ id: placed[0].id }),
      ]);
    });

    it("keeps one recipient set when concurrent stagings of one business event resolve different recipients", async () => {
      const approval = {
        id: "appr_n1race",
        cart_id: "cart_n1race",
        company_id: "comp_n1race",
        created_at: new Date("2026-11-30T10:00:00.000Z"),
      };
      const content = {
        company_name: "Race Company",
        item_count: 1,
        total: "59",
        currency_code: "eur",
      };
      const sets = [
        [{ id: "cus_n1race1", email: "race-1@example.test" }],
        [
          { id: "cus_n1race1", email: "race-1@example.test" },
          { id: "cus_n1race2", email: "race-2@example.test" },
        ],
        [{ id: "cus_n1race3", email: "race-3@example.test" }],
        [],
      ];
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, index) =>
          publication.stagePublicationIntents(
            approvalRequestedIntents({
              approval,
              recipients: sets[index % sets.length],
              content,
              unroutedDetail: ApprovalRoutingDetail.NO_ADMIN,
            })
          )
        )
      );
      const winners = results.filter((result) => result.staged.length);
      expect(winners).toHaveLength(1);
      const stored = await rowsOf(approvalRequestedEventId(approval.id));
      expect(stored.map((row) => row.event_id).sort()).toEqual(
        winners[0].staged.map((row) => row.event_id).sort()
      );
      // One call cannot mix recipients and a routing failure of one event.
      const mixed = {
        ...approval,
        id: "appr_n1mixed",
      };
      await expect(
        publication.stagePublicationIntents([
          ...approvalRequestedIntents({
            approval: mixed,
            recipients: sets[0],
            content,
            unroutedDetail: ApprovalRoutingDetail.NO_ADMIN,
          }),
          ...approvalRequestedIntents({
            approval: mixed,
            recipients: [],
            unroutedDetail: ApprovalRoutingDetail.NO_ADMIN,
          }),
        ])
      ).rejects.toThrow(
        "business event approval-appr_n1mixed-requested has both recipients and an unrouted record"
      );
      expect(await rowsOf(approvalRequestedEventId(mixed.id))).toEqual([]);

      // A soft-deleted row still decides its business event.
      await publication.softDeletePublicationIntents(
        stored.map((row) => row.id)
      );
      const after = await publication.stagePublicationIntents(
        approvalRequestedIntents({
          approval,
          recipients: sets[2],
          content,
          unroutedDetail: ApprovalRoutingDetail.NO_ADMIN,
        })
      );
      expect(after.staged).toEqual([]);
    });

    it("stages nothing when the request compensates after recipient resolution", async () => {
      const buyerC = await token("buyer_c", N1_EMAILS.buyer_c);
      const cart = await createCart(N1_EMAILS.buyer_c, companies.c, buyerC);
      const failure = jest
        .spyOn(publication, "stagePublicationIntents")
        .mockRejectedValueOnce(
          new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "N1 stage failure")
        );
      try {
        const response = await api
          .post(`/store/carts/${cart.id}/approvals`, {}, store.headers(buyerC))
          .catch((error) => error.response);
        expect(response.status).toBe(400);
        expect(response.data.message).toBe("N1 stage failure");
        expect(failure).toHaveBeenCalledTimes(1);
        // The staging call received the resolved envelopes of every admin.
        expect(
          (failure.mock.calls[0][0] as { event_id: string }[]).length
        ).toBeGreaterThanOrEqual(1);
      } finally {
        failure.mockRestore();
      }
      expect(await approvals.listApprovals({ cart_id: cart.id })).toEqual([]);
      expect(
        (await allRows()).filter((row) => row.envelope.cart_id === cart.id)
      ).toEqual([]);
    });

    it("re-stages per recipient the notification rows that an earlier release staged without a recipient", async () => {
      // Two approval requests and one placed order, staged by this release.
      const buyerC = await token("buyer_c", N1_EMAILS.buyer_c);
      const pendingCart = await createCart(N1_EMAILS.buyer_c, companies.c, buyerC);
      const pending = await requestApproval(pendingCart.id, buyerC);
      const decidedCart = await createCart(N1_EMAILS.buyer_c, companies.c, buyerC);
      const decided = await requestApproval(decidedCart.id, buyerC);
      const buyerB = await store.token("buyer_b");
      const orderCart = await store.createCart("buyer_b", buyerB);
      const completed = await store.completeCart(orderCart.id, buyerB);
      const orderBusiness = orderPlacedEventId(completed.order.id);
      await eventually(async () => {
        expect(await rowsOf(orderBusiness)).toHaveLength(1);
      });

      // Replace them with the single rows of a release before N1: the event
      // ID is the business event ID and the envelope has no recipient,
      // template or content. A catch-up pass staged them longer than the
      // overlap after their commit markers. The publisher failed the order
      // row. Since the second request, an admin approved it.
      const stagedAt = new Date(Date.now() + 2 * RECONCILIATION_OVERLAP_MS);
      const legacy = [
        {
          business: approvalRequestedEventId(pending.id),
          status: "pending",
          last_error: null,
          restaged: true,
        },
        {
          business: approvalRequestedEventId(decided.id),
          status: "pending",
          last_error: null,
          restaged: false,
        },
        {
          business: orderBusiness,
          status: "failed",
          last_error: "INVALID_ENVELOPE: missing recipient",
          restaged: true,
        },
      ];
      const current: Record<string, Row[]> = {};
      for (const [index, { business, status, last_error }] of legacy.entries()) {
        current[business] = await rowsOf(business);
        expect(current[business].length).toBeGreaterThanOrEqual(1);
        const [first] = current[business];
        const { version, kind, cart_id, occurred_at } = first.envelope;
        const subject =
          kind === PublicationKind.APPROVAL_REQUESTED
            ? { approval_id: first.envelope.approval_id }
            : { order_id: first.envelope.order_id };
        await dbConnection.raw(
          `DELETE FROM "publication_intent" WHERE "business_event_id" = ?`,
          [business]
        );
        await dbConnection.raw(
          `INSERT INTO "publication_intent" ("id", "event_id", "business_event_id", "topic", "kind", "envelope", "status", "last_error", "failed_at", "created_at")
           VALUES (?, ?, ?, ?, ?, CAST(? AS jsonb), ?, ?, ?, CAST(? AS timestamptz))`,
          [
            `pubint_n1legacy${index}`,
            business,
            business,
            first.topic,
            kind,
            JSON.stringify({
              version,
              event_id: business,
              kind,
              ...subject,
              cart_id,
              occurred_at,
            }),
            status,
            last_error,
            status === "failed" ? new Date() : null,
            stagedAt.toISOString(),
          ]
        );
      }
      await approvals.updateApprovals([
        {
          id: decided.id,
          status: ApprovalStatusType.APPROVED,
          handled_by: customers.admin_c,
        },
      ]);
      // Earlier passes decided every commit marker.
      const later = new Date(Date.now() + 3 * RECONCILIATION_OVERLAP_MS);
      for (const kind of [
        PublicationKind.APPROVAL_REQUESTED,
        PublicationKind.ORDER_PLACED,
      ]) {
        await publication.advanceReconciliationCheckpoint(kind, later);
      }
      await reconcilePublicationSources(getContainer());
      for (const { business, status } of legacy) {
        expect((await rowsOf(business)).map((row) => row.status)).toEqual([
          status,
        ]);
      }

      // The migration removes the rows and the next pass resolves the
      // recipients again. The decided approval needs no notification.
      await dbConnection.raw(REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL);
      for (const { business } of legacy) {
        expect(await rowsOf(business)).toEqual([]);
      }
      const stats = await reconcilePublicationSources(getContainer(), {
        lockTimeoutSeconds: 30,
      });
      expect(stats[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 1, unrouted: 0 })
      );
      expect(stats[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ staged: 1, unrouted: 0 })
      );
      for (const { business, restaged } of legacy) {
        const rows = await rowsOf(business);
        const expected = restaged ? current[business] : [];
        expect(rows.map(routing)).toEqual(expected.map(routing));
        expect(rows.map((row) => row.envelope)).toEqual(
          expected.map((row) => row.envelope)
        );
      }

      // A repeated migration and pass change nothing.
      await dbConnection.raw(REQUEUE_LEGACY_NOTIFICATION_INTENTS_SQL);
      const again = await reconcilePublicationSources(getContainer());
      expect(again[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 0, unrouted: 0 })
      );
      expect(again[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ staged: 0, unrouted: 0 })
      );
    });

    it("stages one approval envelope to each of two admins that share an address", async () => {
      // Medusa permits one address on a customer with an account and on one
      // without an account. Each is a distinct admin, so each receives one.
      const container = getContainer();
      const companyE = await createCompany(container, "N1 Company E", true);
      const shared = "n1-shared-admin-e@example.test";
      await createAccountEmployee(
        container,
        "buyer_e",
        "n1-buyer-e@example.test",
        companyE,
        false
      );
      await createAccountEmployee(container, "admin_e1", shared, companyE, true);
      await createRecipientEmployee(container, "admin_e2", shared, companyE);
      expect(customers.admin_e1).not.toBe(customers.admin_e2);

      const buyerE = await token("buyer_e", "n1-buyer-e@example.test");
      const cartE = await createCart("n1-buyer-e@example.test", companyE, buyerE);
      const approvalE = await requestApproval(cartE.id, buyerE);
      const business = approvalRequestedEventId(approvalE.id);
      const rows = await rowsOf(business);
      const admins = [customers.admin_e1, customers.admin_e2].sort();
      expect(rows.map(routing)).toEqual(
        admins.map((id) => ({
          event_id: `${business}-to-${id}`,
          status: "pending",
          recipient_id: id,
          role: "company_admin",
          template: { type: "approval_request", version: 1 },
        }))
      );
      expect(rows.map((row) => row.envelope.recipient.email)).toEqual([
        shared,
        shared,
      ]);
    });

    it("stages one order confirmation to the committed address of a guest order", async () => {
      const guestEmail = "n1-guest-buyer@example.test";
      const { storefront } = store.fixtures;
      const cart = (
        await api.post(
          "/store/carts",
          {
            region_id: storefront.region_id,
            sales_channel_id: storefront.sales_channel_id,
            email: guestEmail,
            shipping_address: {
              first_name: "Guest",
              last_name: "Example",
              address_1: "Demo Street 1",
              city: "Copenhagen",
              postal_code: "1050",
              country_code: "dk",
            },
            items: [{ variant_id: storefront.variant_id, quantity: 1 }],
          },
          store.headers()
        )
      ).data.cart;
      const completed = await store.completeCart(cart.id, "");
      expect(completed.type).toBe("order");
      const order = completed.order;
      const business = orderPlacedEventId(order.id);
      const rows = await eventually(async () => {
        const found = await rowsOf(business);
        expect(found).toHaveLength(1);
        return found;
      });
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [committed],
      } = await query.graph({
        entity: "order",
        fields: ["id", "email", "customer_id", "display_id"],
        filters: { id: order.id },
      });
      // eslint-disable-next-line no-console
      console.log(`N1 guest order customer_id=${committed.customer_id ?? "none"}`);
      expect(committed.email).toBe(guestEmail);
      expect(rows[0].status).toBe("pending");
      expect(rows[0].last_error).toBeNull();
      expect(rows[0].envelope).toEqual(
        expect.objectContaining({
          order_id: order.id,
          recipient: expect.objectContaining({ role: "buyer", email: guestEmail }),
          template: { type: "order_confirmation", version: 1 },
          content: expect.objectContaining({
            order_display_id: committed.display_id,
            total: String(order.total),
          }),
        })
      );
      expect(rows[0].event_id).toBe(
        `${business}-to-${rows[0].envelope.recipient.id}`
      );
      expect(rows[0].event_id).not.toContain("@");
    });
  },
});
