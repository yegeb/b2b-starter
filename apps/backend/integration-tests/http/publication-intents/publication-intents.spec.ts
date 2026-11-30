import { spawn } from "node:child_process";
import { join } from "node:path";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
  OrderWorkflowEvents,
} from "@medusajs/framework/utils";
import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { createRemoteLinkStep } from "@medusajs/medusa/core-flows";
import type { IEventBusModuleService } from "@medusajs/framework/types";
import { WorkflowManager } from "@medusajs/framework/orchestration";
import {
  config as reconciliationJobConfig,
  PUBLICATION_RECONCILIATION_JOB_ENV,
  PUBLICATION_RECONCILIATION_LOCK_KEY,
} from "../../../src/jobs/reconcile-publication-intents";
import { APPROVAL_MODULE } from "../../../src/modules/approval";
import {
  approvalRequestedEventId,
  orderPlacedEventId,
  PUBLICATION_MODULE,
  PublicationKind,
  PublicationModuleService,
} from "../../../src/modules/publication";
import {
  ApprovalStatusType,
  ApprovalType,
  IApprovalModuleService,
} from "../../../src/types";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import { EVENT_BUS_JOB_OPTIONS } from "../../../src/utils/redis-config";
import { createApprovalStep } from "../../../src/workflows/approval/steps";
import { createApprovalStatusStep } from "../../../src/workflows/approval/steps/create-approval-status";
import { createApprovalsWorkflow } from "../../../src/workflows/approval/workflows";
import {
  reconcilePublicationIntentWorkflow,
  reconcilePublicationSources,
} from "../../../src/workflows/publication";
import { orderPlacedIntent } from "../../../src/workflows/publication/__tests__/notification-fixtures";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { sendQuote } from "../../utils/quotes";

jest.setTimeout(180_000);

const passwords = generateDemoPasswords();
const backendDir = join(__dirname, "..", "..", "..");

/**
 * The approval steps of the request workflow without the cart lock and
 * without the staging step. A run leaves the state of a request whose process
 * stopped after the cart links committed and before the intent was staged.
 */
const approvalStoppedAfterLinks = createWorkflow(
  "e2-approval-stopped-after-links",
  (input: {
    cart_id: string;
    created_by: string;
    status: ApprovalStatusType;
  }) => {
    const approvals = createApprovalStep(input);
    const cartIds = transform(input, ({ cart_id }) => [cart_id]);
    const status = createApprovalStatusStep(cartIds);
    const links = transform({ approvals, status }, ({ approvals, status }) => [
      ...approvals.map((approval) => ({
        [Modules.CART]: { cart_id: approval.cart_id },
        [APPROVAL_MODULE]: { approval_id: approval.id },
      })),
      {
        [Modules.CART]: { cart_id: status.cart_id },
        [APPROVAL_MODULE]: { approval_status_id: status.id },
      },
    ]);
    createRemoteLinkStep(links);
    return new WorkflowResponse(approvals);
  }
);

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

type InspectOutput = {
  pid: number;
  intents: {
    event_id: string;
    kind: string;
    topic: string;
    status: string;
    envelope: unknown;
  }[];
  checkpoints: {
    source: string;
    reconciled_until: string;
    covered_from: string | null;
  }[];
};

/** Reads the intents from a new backend process that serves no events or jobs. */
const inspectInNewProcess = (databaseUrl: string, secrets: string[]) =>
  new Promise<InspectOutput>((resolve, reject) => {
    const child = spawn(
      join(backendDir, "node_modules/.bin/medusa"),
      ["exec", "./src/scripts/inspect-publication-intents.ts"],
      {
        cwd: backendDir,
        env: {
          ...process.env,
          DATABASE_URL: databaseUrl,
          MEDUSA_WORKER_MODE: "server",
          [PUBLICATION_RECONCILIATION_JOB_ENV]: "off",
          NODE_OPTIONS: "",
          TEST_TYPE: "",
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const line = output
        .split("\n")
        .find((entry) => entry.startsWith("PUBLICATION_INTENTS "));
      if (code === 0 && line) {
        resolve(JSON.parse(line.slice("PUBLICATION_INTENTS ".length)));
        return;
      }
      const redacted = secrets
        .filter(Boolean)
        .reduce(
          (text, secret) => text.split(secret).join("<redacted>"),
          output
        );
      reject(
        new MedusaError(
          MedusaError.Types.UNEXPECTED_STATE,
          `The inspection process exited with ${code}:\n${redacted}`
        )
      );
    });
  });

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConfig }) => {
    let store: DemoStore;
    let publication: PublicationModuleService;
    let approvals: IApprovalModuleService;
    const subscriberAttempts = process.env.REDIS_URL
      ? EVENT_BUS_JOB_OPTIONS.attempts
      : 1;

    /** The rows of the business events, which N1 stages per recipient. */
    const intents = async (businessEventIds: string[]) =>
      publication.listPublicationIntents(
        { business_event_id: businessEventIds },
        { order: { created_at: "ASC" } }
      );
    const allIntents = () =>
      publication.listPublicationIntents({}, { order: { created_at: "ASC" } });
    const checkpoint = async (source: string) =>
      (await publication.listReconciliationCheckpoints({ source }))[0]
        .reconciled_until as unknown as Date;
    const orderMarker = async (orderId: string) => {
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const { data } = await query.graph({
        entity: "order_cart",
        fields: ["id", "order_id", "cart_id", "created_at"],
        filters: { order_id: orderId },
      });
      // The generated link type names the column createdAt. Query returns
      // the stored created_at field.
      return data as unknown as {
        id: string;
        order_id: string;
        cart_id: string;
        created_at: Date;
      }[];
    };
    const readOrder = async (orderId: string) => {
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [order],
      } = await query.graph({
        entity: "order",
        fields: ["id", "created_at"],
        filters: { id: orderId },
      });
      return order;
    };

    /**
     * Completes a cart while every subscriber attempt to stage the intent
     * fails, as when the worker stops after the order commits. Returns the
     * order and its cart ID.
     */
    const placeOrderWithFailedSubscriber = async () => {
      const buyer = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", buyer);
      const failure = jest
        .spyOn(publication, "stagePublicationIntents")
        .mockRejectedValue(
          new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "E2 subscriber stopped before staging"
          )
        );
      try {
        const completed = await store.completeCart(cart.id, buyer);
        expect(completed.type).toBe("order");
        await settled(failure, subscriberAttempts);
        return { order: completed.order, cartId: cart.id as string };
      } finally {
        failure.mockRestore();
      }
    };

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
    });

    beforeEach(() => {
      publication = getContainer().resolve(PUBLICATION_MODULE);
      approvals = getContainer().resolve(APPROVAL_MODULE);
    });

    it("stages one intent with a committed Admin approval and none when the request compensates", async () => {
      const buyer = await store.token("buyer_a");
      const { companies } = store.fixtures;

      // Staging fails after the cart links commit: compensation removes the
      // approval, its links and the status, and no intent remains.
      const stageCart = await store.createCart("buyer_a", buyer);
      const stageFailure = jest
        .spyOn(publication, "stagePublicationIntents")
        .mockRejectedValueOnce(
          new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "E2 stage failure"
          )
        );
      try {
        const response = await api
          .post(
            `/store/carts/${stageCart.id}/approvals`,
            {},
            store.headers(buyer)
          )
          .catch((error) => error.response);
        expect(response.status).toBe(400);
        expect(response.data.message).toBe("E2 stage failure");
        expect(stageFailure).toHaveBeenCalledTimes(1);
      } finally {
        stageFailure.mockRestore();
      }
      expect(await approvals.listApprovals({ cart_id: stageCart.id })).toEqual(
        []
      );
      expect(await allIntents()).toEqual([]);

      // The status write fails after the approval write: no intent.
      const statusCart = await store.createCart("buyer_a", buyer);
      const statusFailure = jest
        .spyOn(approvals, "createApprovalStatuses")
        .mockRejectedValueOnce(
          new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "E2 status failure"
          )
        );
      try {
        // The store route passes the same input, including the status.
        const input = {
          cart_id: statusCart.id,
          created_by: store.fixtures.employees.buyer_a.customer_id,
          status: ApprovalStatusType.PENDING,
          type: ApprovalType.ADMIN,
        };
        const outcome = await createApprovalsWorkflow(getContainer()).run({
          input,
          throwOnError: false,
        });
        expect(outcome.errors[0].error.message).toBe("E2 status failure");
      } finally {
        statusFailure.mockRestore();
      }
      expect(await approvals.listApprovals({ cart_id: statusCart.id })).toEqual(
        []
      );
      expect(await allIntents()).toEqual([]);

      // The same cart now commits a request. Its Admin approval has one
      // intent and its sales-manager approval has none.
      await approvals.updateApprovalSettings({
        id: companies.company_a.approval_settings_id,
        requires_sales_manager_approval: true,
      });
      const committed = (
        await api.post(
          `/store/carts/${stageCart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals as {
        id: string;
        type: ApprovalType;
        cart_id: string;
        created_at: string;
      }[];
      expect(committed.map((approval) => approval.type).sort()).toEqual([
        ApprovalType.ADMIN,
        ApprovalType.SALES_MANAGER,
      ]);
      const admin = committed.find(
        (approval) => approval.type === ApprovalType.ADMIN
      )!;
      const [stored] = await approvals.listApprovals({ id: admin.id });
      // Company A has one admin, Approver A, so the request has one row.
      const approver = store.fixtures.employees.approver_a.customer_id;
      const eventId = `${approvalRequestedEventId(admin.id)}-to-${approver}`;
      expect(await allIntents()).toEqual([
        expect.objectContaining({
          event_id: eventId,
          business_event_id: approvalRequestedEventId(admin.id),
          topic: "notifications",
          kind: PublicationKind.APPROVAL_REQUESTED,
          status: "pending",
          published_at: null,
          envelope: expect.objectContaining({
            version: 1,
            event_id: eventId,
            kind: PublicationKind.APPROVAL_REQUESTED,
            business_event_id: approvalRequestedEventId(admin.id),
            approval_id: admin.id,
            cart_id: stageCart.id,
            company_id: companies.company_a.id,
            recipient: expect.objectContaining({
              id: approver,
              role: "company_admin",
            }),
            occurred_at: new Date(
              (stored as unknown as { created_at: Date }).created_at
            ).toISOString(),
          }),
        }),
      ]);

      // A pass finds the sales-manager marker ineligible and stages nothing.
      const stats = await reconcilePublicationSources(getContainer());
      expect(stats[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 0, existing: 1, ineligible: 1 })
      );
      expect(await allIntents()).toHaveLength(1);
    });

    it("keeps pending intents across a process restart while no publisher runs", async () => {
      const buyer = await store.token("buyer_a");
      const cart = await store.createCart("buyer_a", buyer);
      const [approval] = (
        await api.post(
          `/store/carts/${cart.id}/approvals`,
          {},
          store.headers(buyer)
        )
      ).data.approvals;

      const checkoutBuyer = await store.token("buyer_b");
      const checkoutCart = await store.createCart("buyer_b", checkoutBuyer);
      const completed = await store.completeCart(
        checkoutCart.id,
        checkoutBuyer
      );
      expect(completed.type).toBe("order");
      const order = await readOrder(completed.order.id);
      const eventIds = [
        approvalRequestedEventId(approval.id),
        orderPlacedEventId(order.id),
      ];
      // The subscriber stages the order intent when order.placed arrives.
      const staged = await eventually(async () => {
        const rows = await intents(eventIds);
        expect(rows).toHaveLength(2);
        return rows;
      });
      const buyerB = store.fixtures.employees.buyer_b.customer_id;
      expect(staged.find((row) => row.kind === "order.placed")).toEqual(
        expect.objectContaining({
          status: "pending",
          envelope: expect.objectContaining({
            version: 1,
            event_id: `${orderPlacedEventId(order.id)}-to-${buyerB}`,
            kind: PublicationKind.ORDER_PLACED,
            business_event_id: orderPlacedEventId(order.id),
            order_id: order.id,
            cart_id: checkoutCart.id,
            recipient: expect.objectContaining({ id: buyerB, role: "buyer" }),
            occurred_at: new Date(order.created_at).toISOString(),
          }),
        })
      );

      const redisPassword = process.env.REDIS_URL
        ? new URL(process.env.REDIS_URL).password
        : "";
      const inspected = await inspectInNewProcess(dbConfig.clientUrl, [
        process.env.DB_PASSWORD ?? "",
        encodeURIComponent(process.env.DB_PASSWORD ?? ""),
        redisPassword,
        decodeURIComponent(redisPassword),
      ]);
      expect(inspected.pid).not.toBe(process.pid);
      const stagedIds = staged.map((row) => row.event_id);
      expect(
        inspected.intents
          .filter((intent) => stagedIds.includes(intent.event_id))
          .map(({ event_id, status, envelope }) => ({
            event_id,
            status,
            envelope,
          }))
      ).toEqual(
        staged.map(({ event_id, envelope }) => ({
          event_id,
          status: "pending",
          envelope,
        }))
      );
      expect(inspected.checkpoints.map((entry) => entry.source)).toEqual([
        PublicationKind.APPROVAL_REQUESTED,
        PublicationKind.ORDER_PLACED,
      ]);
      // The migrations record a coverage start for each source.
      expect(
        inspected.checkpoints.every((entry) => Boolean(entry.covered_from))
      ).toBe(true);
    });

    it("stages exactly one order intent after the subscriber fails, also on repeated passes and redelivery", async () => {
      const { order, cartId } = await placeOrderWithFailedSubscriber();
      const eventId = orderPlacedEventId(order.id);
      expect(await orderMarker(order.id)).toEqual([
        expect.objectContaining({ order_id: order.id, cart_id: cartId }),
      ]);
      expect(await intents([eventId])).toEqual([]);

      const first = await reconcilePublicationSources(getContainer());
      expect(first[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ staged: 1, in_flight: 0 })
      );
      const committed = await readOrder(order.id);
      const [recovered] = await intents([eventId]);
      const buyerB = store.fixtures.employees.buyer_b.customer_id;
      expect(recovered).toEqual(
        expect.objectContaining({
          status: "pending",
          event_id: `${eventId}-to-${buyerB}`,
          envelope: expect.objectContaining({
            version: 1,
            event_id: `${eventId}-to-${buyerB}`,
            kind: PublicationKind.ORDER_PLACED,
            business_event_id: eventId,
            order_id: order.id,
            cart_id: cartId,
            recipient: expect.objectContaining({ id: buyerB }),
            occurred_at: new Date(committed.created_at).toISOString(),
          }),
        })
      );
      expect(
        (await checkpoint(PublicationKind.ORDER_PLACED)).getTime()
      ).toBeGreaterThanOrEqual(
        new Date((await orderMarker(order.id))[0].created_at).getTime()
      );

      const second = await reconcilePublicationSources(getContainer());
      expect(second[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ staged: 0, existing: 1 })
      );

      // A redelivered order.placed event runs the subscriber again.
      const staging = jest.spyOn(publication, "stagePublicationIntents");
      try {
        const bus = getContainer().resolve<IEventBusModuleService>(
          Modules.EVENT_BUS
        );
        await bus.emit({
          name: OrderWorkflowEvents.PLACED,
          data: { id: order.id },
        });
        await settled(staging, 1);
        await expect(staging.mock.results[0].value).resolves.toEqual({
          staged: [],
          existing: [recovered.event_id],
        });
      } finally {
        staging.mockRestore();
      }

      expect(await intents([eventId])).toEqual([
        expect.objectContaining({ id: recovered.id }),
      ]);
    });

    it("stages one intent when passes, the subscriber workflow and direct writes race for one business key", async () => {
      const { order } = await placeOrderWithFailedSubscriber();
      const eventId = orderPlacedEventId(order.id);
      const outcomes = await Promise.all([
        ...Array.from({ length: 4 }, () =>
          reconcilePublicationIntentWorkflow(getContainer())
            .run({
              input: {
                source: PublicationKind.ORDER_PLACED,
                subject_id: order.id,
                lock_timeout_seconds: 30,
              },
            })
            .then(({ result }) => result.outcome)
        ),
        ...Array.from({ length: 2 }, () =>
          reconcilePublicationSources(getContainer(), {
            lockTimeoutSeconds: 30,
          }).then((stats) =>
            stats[PublicationKind.ORDER_PLACED].staged ? "staged" : "existing"
          )
        ),
      ]);
      expect(outcomes.filter((outcome) => outcome === "staged")).toHaveLength(
        1
      );
      expect(await intents([eventId])).toHaveLength(1);

      // Without the cart lock, the unique index alone keeps one row.
      const synthetic = orderPlacedIntent({
        id: "order_e2race",
        cart_id: "cart_e2race",
        created_at: new Date("2026-11-29T00:00:00.000Z"),
      });
      const direct = await Promise.all(
        Array.from({ length: 5 }, () =>
          publication.stagePublicationIntents([synthetic])
        )
      );
      expect(direct.flatMap((result) => result.staged)).toHaveLength(1);
      expect(direct.flatMap((result) => result.existing)).toEqual(
        Array(4).fill(synthetic.event_id)
      );
      expect(await intents([synthetic.business_event_id])).toHaveLength(1);
    });

    it("stages no intent when cart completion compensates after the order write", async () => {
      const buyer = await store.token("buyer_b");
      const cart = await store.createCart("buyer_b", buyer);
      const payment = getContainer().resolve(Modules.PAYMENT);
      const orderModule = getContainer().resolve(Modules.ORDER);
      const createOrders = jest.spyOn(orderModule, "createOrders");
      // Payment authorization runs after the order, its cart link and the
      // staged order.placed event.
      const authorization = jest
        .spyOn(payment, "authorizePaymentSession")
        .mockRejectedValueOnce(
          new MedusaError(
            MedusaError.Types.NOT_ALLOWED,
            "E2 payment authorization failure"
          )
        );
      const staging = jest.spyOn(publication, "stagePublicationIntents");
      let created: { id: string };
      try {
        const response = await store
          .completeCart(cart.id, buyer)
          .catch((error) => error.response);
        expect(response.status).toBe(400);
        expect(response.data.message).toBe("E2 payment authorization failure");
        expect(authorization).toHaveBeenCalledTimes(1);
        expect(createOrders).toHaveBeenCalledTimes(1);
        [created] = await createOrders.mock.results[0].value;
      } finally {
        authorization.mockRestore();
        createOrders.mockRestore();
      }
      expect(await readOrder(created.id)).toBeUndefined();
      expect(await orderMarker(created.id)).toEqual([]);

      try {
        const stats = await reconcilePublicationSources(getContainer());
        expect(stats[PublicationKind.ORDER_PLACED]).toEqual(
          expect.objectContaining({ markers: 0, staged: 0 })
        );
        expect(staging).not.toHaveBeenCalled();
      } finally {
        staging.mockRestore();
      }
      expect(await allIntents()).toEqual([]);
    });

    it("stages no intent for a link created before the recorded coverage start, also inside the overlap", async () => {
      const { order } = await placeOrderWithFailedSubscriber();
      const [marker] = await orderMarker(order.id);
      // Record the coverage start just after the order, as the migration does
      // on a store that already holds this order.
      const coverageStart = new Date(new Date(marker.created_at).getTime() + 1);
      const [row] = await publication.listReconciliationCheckpoints({
        source: PublicationKind.ORDER_PLACED,
      });
      await publication.updateReconciliationCheckpoints({
        id: row.id,
        reconciled_until: coverageStart,
        covered_from: coverageStart,
      });

      const stats = await reconcilePublicationSources(getContainer());
      expect(stats[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ markers: 0, staged: 0 })
      );
      expect(await intents([orderPlacedEventId(order.id)])).toEqual([]);
    });

    it("leaves an in-flight completion and a quote draft order unstaged", async () => {
      const { order, cartId } = await placeOrderWithFailedSubscriber();
      const eventId = orderPlacedEventId(order.id);
      const [marker] = await orderMarker(order.id);
      const before = await checkpoint(PublicationKind.ORDER_PLACED);

      // The cart lock is held as by a completion that has not finished.
      const locking = getContainer().resolve(Modules.LOCKING);
      await locking.acquire(cartId, { ownerId: "e2-in-flight", expire: 120 });
      try {
        const blocked = await reconcilePublicationSources(getContainer());
        expect(blocked[PublicationKind.ORDER_PLACED]).toEqual(
          expect.objectContaining({ staged: 0, in_flight: 1 })
        );
        expect(await intents([eventId])).toEqual([]);
        const held = await checkpoint(PublicationKind.ORDER_PLACED);
        expect(held.getTime()).toBe(before.getTime());
        expect(held.getTime()).toBeLessThan(
          new Date(marker.created_at).getTime()
        );
      } finally {
        await locking.release(cartId, { ownerId: "e2-in-flight" });
      }
      const released = await reconcilePublicationSources(getContainer());
      expect(released[PublicationKind.ORDER_PLACED]).toEqual(
        expect.objectContaining({ staged: 1, in_flight: 0 })
      );
      expect(await intents([eventId])).toHaveLength(1);

      // A quote's draft order has no cart link before or after acceptance.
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
      expect(await orderMarker(quote.draft_order_id)).toEqual([]);
      expect(await intents([orderPlacedEventId(quote.draft_order_id)])).toEqual(
        []
      );
      expect(
        (await allIntents()).filter(
          (intent) => intent.kind === PublicationKind.ORDER_PLACED
        )
      ).toEqual([expect.objectContaining({ business_event_id: eventId })]);
    });

    it("stages one approval intent after a request stops between the link commit and staging", async () => {
      const buyer = await store.token("buyer_a");
      const cart = await store.createCart("buyer_a", buyer);
      const { result } = await approvalStoppedAfterLinks(getContainer()).run({
        input: {
          cart_id: cart.id,
          created_by: store.fixtures.employees.buyer_a.customer_id,
          status: ApprovalStatusType.PENDING,
        },
      });
      const [approval] = result;
      const eventId = approvalRequestedEventId(approval.id);
      expect(await intents([eventId])).toEqual([]);

      const first = await reconcilePublicationSources(getContainer());
      expect(first[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 1 })
      );
      const second = await reconcilePublicationSources(getContainer());
      expect(second[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 0, existing: 1 })
      );
      expect(await intents([eventId])).toEqual([
        expect.objectContaining({
          status: "pending",
          envelope: expect.objectContaining({
            approval_id: approval.id,
            cart_id: cart.id,
            recipient: expect.objectContaining({
              id: store.fixtures.employees.approver_a.customer_id,
            }),
          }),
        }),
      ]);

      // A rejected approval is not eligible for a new intent.
      const rejectedCart = await store.createCart("buyer_a", buyer);
      const { result: rejected } = await approvalStoppedAfterLinks(
        getContainer()
      ).run({
        input: {
          cart_id: rejectedCart.id,
          created_by: store.fixtures.employees.buyer_a.customer_id,
          status: ApprovalStatusType.PENDING,
        },
      });
      await api.post(
        `/store/approvals/${rejected[0].id}`,
        { status: "rejected" },
        store.headers(await store.token("approver_a"))
      );
      const third = await reconcilePublicationSources(getContainer());
      expect(third[PublicationKind.APPROVAL_REQUESTED]).toEqual(
        expect.objectContaining({ staged: 0, ineligible: 1 })
      );
      expect(await intents([approvalRequestedEventId(rejected[0].id)])).toEqual(
        []
      );
    });

    it("runs the pass from the scheduled job and skips while another pass holds its lock", async () => {
      expect(reconciliationJobConfig).toEqual({
        name: "reconcile-publication-intents",
        schedule: "* * * * *",
      });
      // Medusa's job loader registers each job as a scheduled workflow. The
      // test runs that workflow, as the scheduler does every minute.
      const jobWorkflowId = `job-${reconciliationJobConfig.name}`;
      expect(
        WorkflowManager.getWorkflow(jobWorkflowId)?.options.schedule
      ).toEqual(expect.objectContaining({ cron: "* * * * *" }));
      const runScheduledJob = () =>
        getContainer()
          .resolve(Modules.WORKFLOW_ENGINE)
          .run(jobWorkflowId, { input: {}, throwOnError: true });
      const previous = process.env[PUBLICATION_RECONCILIATION_JOB_ENV];
      const locking = getContainer().resolve(Modules.LOCKING);
      // Hold the pass lock before the job is enabled, so a scheduled pass in
      // this process also skips until the lock is released.
      await locking.acquire(PUBLICATION_RECONCILIATION_LOCK_KEY, {
        ownerId: "e2-other-pass",
        expire: 120,
      });
      let held = true;
      try {
        process.env[PUBLICATION_RECONCILIATION_JOB_ENV] = "on";
        const { order } = await placeOrderWithFailedSubscriber();
        await runScheduledJob();
        expect(await intents([orderPlacedEventId(order.id)])).toEqual([]);

        await locking.release(PUBLICATION_RECONCILIATION_LOCK_KEY, {
          ownerId: "e2-other-pass",
        });
        held = false;
        await runScheduledJob();
        expect(await intents([orderPlacedEventId(order.id)])).toHaveLength(1);

        process.env[PUBLICATION_RECONCILIATION_JOB_ENV] = "off";
        const { order: later } = await placeOrderWithFailedSubscriber();
        await runScheduledJob();
        expect(await intents([orderPlacedEventId(later.id)])).toEqual([]);
      } finally {
        if (held) {
          await locking.release(PUBLICATION_RECONCILIATION_LOCK_KEY, {
            ownerId: "e2-other-pass",
          });
        }
        if (previous === undefined) {
          delete process.env[PUBLICATION_RECONCILIATION_JOB_ENV];
        } else {
          process.env[PUBLICATION_RECONCILIATION_JOB_ENV] = previous;
        }
      }
    });
  },
});
