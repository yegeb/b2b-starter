import { randomBytes } from "node:crypto";
import {
  medusaIntegrationTestRunner,
  TestEventUtils,
} from "@medusajs/test-utils";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  PUBLISHABLE_KEY_HEADER,
} from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
  transform,
} from "@medusajs/framework/workflows-sdk";
import type { IEventBusModuleService } from "@medusajs/framework/types";
import initialDataSeed from "../../../src/migration-scripts/initial-data-seed";
import {
  createDemoFixtures,
  DEMO_EMAILS,
  DEMO_PAYMENT_PROVIDER_ID,
  DemoAccountKey,
  DemoFixtures,
} from "../../../src/scripts/demo-fixtures";
import { createApprovalsWorkflow } from "../../../src/workflows/approval/workflows";
import { APPROVAL_MODULE } from "../../../src/modules/approval";
import { ApprovalType, IApprovalModuleService } from "../../../src/types";
import { merchantSendQuoteWorkflow } from "../../../src/workflows/quote/workflows";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { previewQuote } from "../../utils/quotes";
import { waitForRedisEventBusIdle } from "../../utils/event-bus";

jest.setTimeout(120_000);

const passwords = Object.fromEntries(
  (["merchant", "buyer_a", "approver_a", "buyer_b"] as DemoAccountKey[]).map(
    (key) => [key, randomBytes(24).toString("base64url")]
  )
) as Record<DemoAccountKey, string>;

let failureStepCalls = 0;
let sendStatusBeforeFailure: string | undefined;
const failAfterTransition = createStep(
  "e1-fail-after-transition",
  async (quoteId: string, { container }): Promise<StepResponse<void>> => {
    failureStepCalls++;
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const {
      data: [quote],
    } = await query.graph({
      entity: "quote",
      fields: ["id", "status"],
      filters: { id: quoteId },
    });
    sendStatusBeforeFailure = quote.status;
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "E1 deliberate failure"
    );
  }
);

const failSendWorkflow = createWorkflow(
  "e1-fail-send",
  (input: { quote_id: string; edit_version: number }) => {
    const sent = merchantSendQuoteWorkflow.runAsStep({ input });
    const marker = transform(
      { sent, quote_id: input.quote_id },
      ({ quote_id }) => quote_id
    );
    const failed = failAfterTransition(marker);
    return new WorkflowResponse(failed);
  }
);

type CapturedEvent = { name: string; data: any };

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let fixtures: DemoFixtures;
    let key: string;
    let bus: IEventBusModuleService;
    let events: CapturedEvent[];
    let sequence = 0;
    let observedOrderLinks: Promise<unknown>[];
    const subscriberId = "e1-boundary-observer";
    const observe = async (event: CapturedEvent) => {
      events.push(event);
      if (event.name === "order.placed") {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
        observedOrderLinks.push(
          query.graph({
            entity: "order_cart",
            fields: ["order_id", "cart_id"],
            filters: { order_id: event.data.id },
          })
        );
      }
    };
    const headers = (token?: string) => ({
      headers: {
        [PUBLISHABLE_KEY_HEADER]: key,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
    });
    const token = async (account: DemoAccountKey) =>
      (
        await api.post(
          `/auth/${account === "merchant" ? "user" : "customer"}/emailpass`,
          { email: DEMO_EMAILS[account], password: passwords[account] }
        )
      ).data.token as string;
    const adminHeaders = (value: string) => ({
      headers: { authorization: `Bearer ${value}` },
    });
    const cart = async (account: "buyer_a" | "buyer_b", value: string) => {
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
            items: [{ variant_id: storefront.variant_id, quantity: 1 }],
          },
          headers(value)
        )
      ).data.cart;
    };
    const barrier = async () => {
      const marker = ++sequence;
      await bus.emit({
        name: "e1.boundary.sentinel",
        data: { marker },
        options: { priority: 2097152 },
      });
      for (let attempt = 0; attempt < 200; attempt++) {
        if (
          events.some(
            (event) =>
              event.name === "e1.boundary.sentinel" &&
              event.data.marker === marker
          )
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("Event sentinel was not delivered");
    };
    beforeAll(async () => {
      const container = getContainer();
      const providers = describeRuntimeProviders(container);
      expect(providers.eventBus.service).toBe(
        process.env.REDIS_URL ? "RedisEventBusService" : "LocalEventBusService"
      );
      expect(providers.workflowEngine.storage).toBe(
        process.env.REDIS_URL
          ? "RedisDistributedTransactionStorage"
          : "InMemoryDistributedTransactionStorage"
      );
      const eventBus = container.resolve(Modules.EVENT_BUS);
      // TestEventUtils wraps a local bus only; seed completion is awaited by the
      // fixture in the local suite. Redis waits for its queue at the end.
      const seeded = process.env.REDIS_URL
        ? undefined
        : TestEventUtils.waitSubscribersExecution(
            "product-option.created",
            eventBus
          );
      await initialDataSeed({ container });
      if (seeded) await seeded;
      fixtures = await createDemoFixtures(container, { passwords });
      const query = container.resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [apiKey],
      } = await query.graph({
        entity: "api_key",
        fields: ["token"],
        filters: { id: fixtures.storefront.publishable_api_key_id },
      });
      key = apiKey.token;
      // The runner closes the database connections in the first beforeEach.
      // A seed subscriber that still runs then fails, and its retry would
      // reach the observer of a test.
      if (process.env.REDIS_URL) await waitForRedisEventBusIdle(container);
    });
    beforeEach(() => {
      events = [];
      observedOrderLinks = [];
      bus = getContainer().resolve(Modules.EVENT_BUS);
      bus.subscribe("*", observe, { subscriberId });
    });
    afterEach(() => {
      bus.unsubscribe("*", observe, { subscriberId });
    });

    it("observes a committed approval and its compensation", async () => {
      const buyer = await token("buyer_a");
      const committedCart = await cart("buyer_a", buyer);
      await barrier();
      events.length = 0;
      const { data } = await api.post(
        `/store/carts/${committedCart.id}/approvals`,
        {},
        headers(buyer)
      );
      await barrier();
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [linked],
      } = await query.graph({
        entity: "cart",
        fields: ["id", "approvals.*", "approval_status.*"],
        filters: { id: committedCart.id },
      });
      expect(data.approvals).toEqual([
        expect.objectContaining({
          cart_id: committedCart.id,
          type: "admin",
          status: "pending",
        }),
      ]);
      expect(linked.approvals).toEqual([
        expect.objectContaining({
          id: data.approvals[0].id,
          status: "pending",
        }),
      ]);
      expect(linked.approval_status).toEqual(
        expect.objectContaining({ status: "pending" })
      );
      expect(
        events
          .filter((event) => event.name === "approval.approval.created")
          .map((event) => event.data)
      ).toEqual([expect.objectContaining({ id: data.approvals[0].id })]);
      expect(events.map((event) => event.name)).toEqual(
        expect.arrayContaining([
          "approval.approval-status.created",
          "LinkCartCartApprovalApproval.attached",
          "LinkCartCartApprovalApprovalStatus.attached",
        ])
      );

      const failedCart = await cart("buyer_a", buyer);
      await barrier();
      events.length = 0;
      const approvalService =
        getContainer().resolve<IApprovalModuleService>(APPROVAL_MODULE);
      let approvalCreated!: () => void;
      const created = new Promise<void>((resolve) => {
        approvalCreated = resolve;
      });
      const createApprovals =
        approvalService.createApprovals.bind(approvalService);
      const createSpy = jest
        .spyOn(approvalService, "createApprovals")
        .mockImplementationOnce(async (...args: any[]) => {
          const result = await createApprovals(...args);
          approvalCreated();
          return result;
        });
      const deleteSpy = jest.spyOn(approvalService, "deleteApprovals");
      const statusSpy = jest
        .spyOn(approvalService, "createApprovalStatuses")
        .mockImplementationOnce(async () => {
          await created;
          throw new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "E1 deliberate failure"
          );
        });
      try {
        const approvalInput = {
          cart_id: failedCart.id,
          created_by: fixtures.employees.buyer_a.customer_id,
          status: "pending",
          type: ApprovalType.ADMIN,
        };
        const outcome = await createApprovalsWorkflow(getContainer()).run({
          input: approvalInput,
          throwOnError: false,
        });
        expect(outcome.errors[0].error.message).toBe("E1 deliberate failure");
        expect(createSpy).toHaveBeenCalledTimes(1);
        expect(deleteSpy).toHaveBeenCalledTimes(1);
      } finally {
        createSpy.mockRestore();
        deleteSpy.mockRestore();
        statusSpy.mockRestore();
      }
      await barrier();
      const {
        data: [rolledBack],
      } = await query.graph({
        entity: "cart",
        fields: ["id", "approvals.*", "approval_status.*"],
        filters: { id: failedCart.id },
      });
      expect(rolledBack.approvals).toHaveLength(0);
      expect(rolledBack.approval_status).toBeFalsy();
      expect(
        await approvalService.listApprovals({ cart_id: failedCart.id })
      ).toEqual([]);
      expect(events.map((event) => event.name)).toEqual([
        "e1.boundary.sentinel",
      ]);
    });

    it("restores a rejected approval status when a retry fails after the status write", async () => {
      const buyer = await token("buyer_a");
      const approver = await token("approver_a");
      const retryCart = await cart("buyer_a", buyer);
      const first = (
        await api.post(
          `/store/carts/${retryCart.id}/approvals`,
          {},
          headers(buyer)
        )
      ).data.approvals[0];
      await api.post(
        `/store/approvals/${first.id}`,
        { status: "rejected" },
        headers(approver)
      );
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const readStatus = async () =>
        (
          await query.graph({
            entity: "approval_status",
            fields: ["id", "status", "cart_id"],
            filters: { cart_id: retryCart.id },
          })
        ).data;
      const before = await readStatus();
      expect(before).toEqual([expect.objectContaining({ status: "rejected" })]);
      await barrier();
      events.length = 0;
      const link = getContainer().resolve(ContainerRegistrationKeys.LINK);
      const failLink = jest
        .spyOn(link, "create")
        .mockRejectedValueOnce(
          new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "E1 link failure")
        );
      try {
        const response = await api
          .post(`/store/carts/${retryCart.id}/approvals`, {}, headers(buyer))
          .catch((error) => error.response);
        expect(response.status).toBe(400);
        expect(response.data.message).toBe("E1 link failure");
      } finally {
        failLink.mockRestore();
      }
      await barrier();
      expect(await readStatus()).toEqual(before);
      expect(events.map((event) => event.name)).toEqual([
        "e1.boundary.sentinel",
      ]);
    });

    it("traces quote send, compensation, acceptance, and a placed cart order", async () => {
      const buyer = await token("buyer_a");
      const merchant = await token("merchant");
      const quoteCart = await cart("buyer_a", buyer);
      await barrier();
      events.length = 0;
      const requested = (
        await api.post(
          "/store/quotes?fields=+draft_order.is_draft_order",
          { cart_id: quoteCart.id },
          headers(buyer)
        )
      ).data.quote;
      expect(requested.draft_order.is_draft_order).toBe(true);
      await barrier();
      expect(events.filter((event) => event.name === "order.placed")).toEqual(
        []
      );
      expect(events.map((event) => event.name)).toEqual(
        expect.arrayContaining(["order.order.created", "quote.quote.created"])
      );
      const { edit_version } = await previewQuote(
        api,
        requested.id,
        adminHeaders(merchant)
      );
      await barrier();
      events.length = 0;
      const failedSend = await failSendWorkflow(getContainer()).run({
        input: { quote_id: requested.id, edit_version },
        throwOnError: false,
      });
      expect(failedSend.errors[0].error.message).toBe("E1 deliberate failure");
      expect(failureStepCalls).toBe(1);
      expect(sendStatusBeforeFailure).toBe("pending_customer");
      await barrier();
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [restored],
      } = await query.graph({
        entity: "quote",
        fields: ["id", "status"],
        filters: { id: requested.id },
      });
      expect(restored.status).toBe("pending_merchant");
      expect(events.map((event) => event.name)).toEqual([
        "e1.boundary.sentinel",
      ]);
      events.length = 0;
      const sent = (
        await api.post(
          `/admin/quotes/${requested.id}/send`,
          { edit_version },
          adminHeaders(merchant)
        )
      ).data.quote;
      expect(sent.status).toBe("pending_customer");
      await barrier();
      expect(
        events
          .filter((event) => event.name === "quote.quote.updated")
          .map((event) => event.data)
      ).toEqual([expect.objectContaining({ id: requested.id })]);
      expect(events.filter((event) => event.name === "order.placed")).toEqual(
        []
      );
      events.length = 0;
      const accepted = (
        await api.post(
          `/store/quotes/${requested.id}/accept?fields=+draft_order.is_draft_order`,
          {},
          headers(buyer)
        )
      ).data.quote;
      expect(accepted.draft_order.is_draft_order).toBe(false);
      await barrier();
      expect(events.filter((event) => event.name === "order.placed")).toEqual(
        []
      );
      expect(events.map((event) => event.name)).toEqual(
        expect.arrayContaining([
          "quote.quote.updated",
          "order.order.updated",
          "order-edit.confirmed",
        ])
      );
      const { data: quoteLinks } = await query.graph({
        entity: "order_cart",
        fields: ["order_id", "cart_id"],
        filters: { order_id: requested.draft_order_id },
      });
      expect(quoteLinks).toEqual([]);
      events.length = 0;
      const checkoutToken = await token("buyer_b");
      const checkoutCart = await cart("buyer_b", checkoutToken);
      const options = (
        await api.get(
          `/store/shipping-options?cart_id=${checkoutCart.id}`,
          headers(checkoutToken)
        )
      ).data.shipping_options;
      expect(options.length).toBeGreaterThan(0);
      await api.post(
        `/store/carts/${checkoutCart.id}/shipping-methods`,
        { option_id: options[0].id },
        headers(checkoutToken)
      );
      const collection = (
        await api.post(
          "/store/payment-collections",
          { cart_id: checkoutCart.id },
          headers(checkoutToken)
        )
      ).data.payment_collection;
      await api.post(
        `/store/payment-collections/${collection.id}/payment-sessions`,
        { provider_id: DEMO_PAYMENT_PROVIDER_ID },
        headers(checkoutToken)
      );
      const completed = (
        await api.post(
          `/store/carts/${checkoutCart.id}/complete`,
          {},
          headers(checkoutToken)
        )
      ).data;
      expect(completed.type).toBe("order");
      await barrier();
      expect(
        events
          .filter((event) => event.name === "order.placed")
          .map((event) => event.data)
      ).toEqual([{ id: completed.order.id }]);
      const { data: links } = await query.graph({
        entity: "order_cart",
        fields: ["order_id", "cart_id"],
        filters: { order_id: completed.order.id },
      });
      expect(links).toEqual([
        expect.objectContaining({
          order_id: completed.order.id,
          cart_id: checkoutCart.id,
        }),
      ]);
      expect(await Promise.all(observedOrderLinks)).toEqual([
        expect.objectContaining({
          data: [
            expect.objectContaining({
              order_id: completed.order.id,
              cart_id: checkoutCart.id,
            }),
          ],
        }),
      ]);
    });
  },
});
