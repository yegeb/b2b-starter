import { createHash } from "node:crypto";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import type { ILockingModule } from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  MedusaError,
  Modules,
} from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { QUOTE_MODULE } from "../../../src/modules/quote";
import type QuoteModuleService from "../../../src/modules/quote/service";
import {
  QUOTE_CHANGED_AFTER_SEND_MESSAGE,
  QUOTE_CHANGED_MESSAGE,
} from "../../../src/modules/quote/service";
import {
  QUOTE_DRAFT_BUSY_MESSAGE,
  QUOTE_DRAFT_LOCK,
} from "../../../src/workflows/quote/steps/quote-draft-lock";
import { merchantSendQuoteWorkflow } from "../../../src/workflows/quote/workflows";
import { describeRuntimeProviders } from "../../../src/utils/runtime-providers";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { previewQuote } from "../../utils/quotes";

jest.setTimeout(240_000);

const passwords = generateDemoPasswords();

/** A note that only the merchant sees. No snapshot or intent may hold it. */
const INTERNAL_NOTE = "q1-internal-note-not-for-the-buyer";

type RevisionRow = {
  id: string;
  quote_id: string;
  revision: number;
  from_status: string;
  edit_version: number;
  snapshot: any;
  snapshot_hash: string;
  event_id: string;
  topic: string;
  kind: string;
  envelope: any;
  status: string;
  attempts: number;
  claimed_by: string | null;
  created_at: Date;
};

/** The canonical JSON of the snapshot contract: sorted keys, no spaces. */
const canonical = (value: unknown): string =>
  value === null || typeof value !== "object"
    ? JSON.stringify(value)
    : Array.isArray(value)
    ? `[${value.map(canonical).join(",")}]`
    : `{${Object.keys(value as object)
        .sort()
        .map(
          (key) =>
            `${JSON.stringify(key)}:${canonical((value as any)[key])}`
        )
        .join(",")}}`;

const sha256 = (text: string) =>
  createHash("sha256").update(text, "utf8").digest("hex");

/** The claim of a worker publisher, as a step of a test workflow. */
const claimSentRevisionStep = createStep(
  "q1-claim-sent-revision",
  async (input: { claim: boolean }, { container }) => {
    if (!input.claim) {
      return new StepResponse(void 0);
    }
    const quotes = container.resolve<QuoteModuleService>(QUOTE_MODULE);
    await quotes.claimPublicationIntents({
      owner: "q1-test-publisher",
      limit: 10,
      leaseMs: 60_000,
    });
    return new StepResponse(void 0);
  }
);

const failAfterSendStep = createStep(
  "q1-fail-after-send",
  async (_input: { revision: number }): Promise<StepResponse<void>> => {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "Q1 deliberate failure after the send"
    );
  }
);

/** A parent workflow whose step after the send fails. */
const failAfterSendWorkflow = createWorkflow(
  "q1-fail-after-send",
  (input: { quote_id: string; edit_version: number; claim: boolean }) => {
    const sent = merchantSendQuoteWorkflow.runAsStep({
      input: { quote_id: input.quote_id, edit_version: input.edit_version },
    });
    const marker = transform({ sent }, ({ sent }) => ({
      revision: sent.revision,
    }));
    const claim = transform({ input, marker }, ({ input }) => ({
      claim: input.claim,
    }));
    claimSentRevisionStep(claim);
    failAfterSendStep(marker);
    return new WorkflowResponse(marker);
  }
);

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let merchant: { headers: Record<string, string> };
    let buyer: string;

    beforeAll(async () => {
      const container = getContainer();
      const providers = describeRuntimeProviders(container);
      expect(providers.locking.defaultProvider).toBe(
        process.env.REDIS_URL ? "locking-redis" : "in-memory"
      );
      store = await seedDemoStore(api, container, passwords);
    });

    beforeEach(async () => {
      merchant = store.adminHeaders(await store.token("merchant"));
      buyer = await store.token("buyer_a");
    });

    const quoteModule = () =>
      getContainer().resolve<QuoteModuleService>(QUOTE_MODULE);

    const revisions = async (quoteId: string): Promise<RevisionRow[]> =>
      (
        await dbConnection.raw(
          `SELECT * FROM "quote_revision" WHERE "quote_id" = ? ORDER BY "revision"`,
          [quoteId]
        )
      ).rows;

    const quoteRow = async (
      quoteId: string
    ): Promise<{ status: string; edit_version: number }> =>
      (
        await dbConnection.raw(
          `SELECT "status", "edit_version" FROM "quote" WHERE "id" = ?`,
          [quoteId]
        )
      ).rows[0];

    /** Buyer A requests a quote for one webcam, with or without shipping. */
    const requestQuote = async (options: { shipping?: boolean } = {}) => {
      const cart = await store.createCart("buyer_a", buyer);
      if (options.shipping) {
        const shippingOptions = (
          await api.get(
            `/store/shipping-options?cart_id=${cart.id}`,
            store.headers(buyer)
          )
        ).data.shipping_options;
        await api.post(
          `/store/carts/${cart.id}/shipping-methods`,
          { option_id: shippingOptions[0].id },
          store.headers(buyer)
        );
      }
      return (
        await api.post(
          "/store/quotes",
          { cart_id: cart.id },
          store.headers(buyer)
        )
      ).data.quote as {
        id: string;
        draft_order_id: string;
        draft_order: { items: { id: string }[] };
      };
    };

    /** The merchant changes the original line through the Admin order edit. */
    const editLine = async (
      quote: Awaited<ReturnType<typeof requestQuote>>,
      change: { quantity: number; unit_price: number }
    ) =>
      api.post(
        `/admin/order-edits/${quote.draft_order_id}/items/item/${quote.draft_order.items[0].id}`,
        { ...change, internal_note: INTERNAL_NOTE },
        merchant
      );

    const send = (quoteId: string, editVersion: number) =>
      api
        .post(
          `/admin/quotes/${quoteId}/send`,
          { edit_version: editVersion },
          merchant
        )
        .catch((error) => error.response);

    const draftOrder = async (quoteId: string) =>
      (
        await api.get(
          `/admin/quotes/${quoteId}?fields=id,draft_order.id,draft_order.currency_code,draft_order.display_id`,
          merchant
        )
      ).data.quote.draft_order as { currency_code: string; display_id: number };

    /**
     * The frozen fields equal the preview field by field: the exact `raw_*`
     * decimal that Medusa returns and the number that the page formats.
     */
    const expectFrozenPreview = (
      snapshot: any,
      preview: any,
      draft: { currency_code: string; display_id: number }
    ) => {
      const decimal = (source: any, field: string) => {
        const raw = source[`raw_${field}`]?.value;
        expect(typeof raw).toBe("string");
        return raw as string;
      };
      const number = (value: string) => Number(value);
      expect(snapshot.currency_code).toBe(draft.currency_code);
      expect(snapshot.display_id).toBe(draft.display_id);
      expect(snapshot.lines.map((line: any) => line.line_id).sort()).toEqual(
        preview.items.map((item: any) => item.id).sort()
      );
      for (const item of preview.items) {
        const line = snapshot.lines.find(
          (entry: any) => entry.line_id === item.id
        );
        expect(line).toEqual({
          line_id: item.id,
          title: item.title,
          subtitle: item.subtitle ?? null,
          product_title: item.product_title ?? null,
          variant_title: item.variant_title ?? null,
          variant_sku: item.variant_sku ?? null,
          quantity: decimal(item, "quantity"),
          unit_price: decimal(item, "unit_price"),
          is_tax_inclusive: item.is_tax_inclusive,
          subtotal: decimal(item, "subtotal"),
          discount_total: decimal(item, "discount_total"),
          tax_total: decimal(item, "tax_total"),
          total: decimal(item, "total"),
          tax_lines: item.tax_lines.map((taxLine: any) => ({
            code: taxLine.code,
            description: taxLine.description,
            rate: decimal(taxLine, "rate"),
            total: decimal(taxLine, "total"),
          })),
          adjustments: item.adjustments.map((adjustment: any) => ({
            code: adjustment.code ?? null,
            description: adjustment.description ?? null,
            amount: decimal(adjustment, "amount"),
          })),
        });
        for (const field of [
          "quantity",
          "unit_price",
          "subtotal",
          "tax_total",
          "total",
        ]) {
          expect(number(line[field])).toBe(item[field]);
        }
      }
      expect(snapshot.shipping_methods).toHaveLength(
        preview.shipping_methods.length
      );
      for (const method of preview.shipping_methods) {
        const frozen = snapshot.shipping_methods.find(
          (entry: any) => entry.shipping_method_id === method.id
        );
        expect(frozen).toEqual(
          expect.objectContaining({
            name: method.name,
            amount: decimal(method, "amount"),
            subtotal: decimal(method, "subtotal"),
            tax_total: decimal(method, "tax_total"),
            total: decimal(method, "total"),
          })
        );
        expect(number(frozen.total)).toBe(method.total);
      }
      for (const field of Object.keys(snapshot.totals)) {
        expect(snapshot.totals[field]).toBe(decimal(preview, field));
        expect(number(snapshot.totals[field])).toBe(preview[field]);
      }
    };

    /** The row holds the snapshot, its hash and the version 1 intent. */
    const expectIntentRow = (
      row: RevisionRow,
      quoteId: string,
      revision: number,
      snapshot: any
    ) => {
      const eventId = `quote-${quoteId}-sent-r${revision}`;
      expect(row).toEqual(
        expect.objectContaining({
          revision,
          event_id: eventId,
          topic: "quote-documents",
          kind: "quote.document.requested",
          status: "pending",
          attempts: 0,
          claimed_by: null,
          snapshot_hash: sha256(canonical(snapshot)),
        })
      );
      expect(row.snapshot).toEqual(snapshot);
      expect(row.envelope).toEqual({
        version: 1,
        event_id: eventId,
        kind: "quote.document.requested",
        quote_id: quoteId,
        revision,
        snapshot,
        occurred_at: new Date(row.created_at).toISOString(),
      });
      const text = JSON.stringify(row);
      expect(text).not.toContain(INTERNAL_NOTE);
      expect(text).not.toContain("buyer-a@example.test");
    };

    describe("the frozen snapshot", () => {
      it("freezes the A3 merchant edit with the fields of the merchant preview and the buyer preview", async () => {
        const quote = await requestQuote();
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const preview = await previewQuote(api, quote.id, merchant);
        expect(preview.edit_version).toBeGreaterThanOrEqual(1);

        const response = await send(quote.id, preview.edit_version);
        expect(response.status).toBe(200);
        expect(response.data.quote.status).toBe("pending_customer");
        const { revision } = response.data;
        expect(revision).toEqual(
          expect.objectContaining({
            quote_id: quote.id,
            revision: 1,
            event_id: `quote-${quote.id}-sent-r1`,
            edit_version: preview.edit_version,
            from_status: "pending_merchant",
          })
        );

        // The A3 reference: quantity 2, unit price 24 and total 48 EUR.
        expect(revision.snapshot.currency_code).toBe("eur");
        expect(revision.snapshot.lines).toEqual([
          expect.objectContaining({
            quantity: "2",
            unit_price: "24",
            subtotal: "48",
            tax_total: "0",
            total: "48",
            variant_sku: "WEBCAM-BLACK",
          }),
        ]);
        expect(revision.snapshot.shipping_methods).toEqual([]);
        expect(revision.snapshot.totals.total).toBe("48");

        const draft = await draftOrder(quote.id);
        expectFrozenPreview(revision.snapshot, preview.order, draft);
        const buyerPreview = (
          await api.get(
            `/store/quotes/${quote.id}/preview`,
            store.headers(buyer)
          )
        ).data.quote.order_preview;
        expectFrozenPreview(revision.snapshot, buyerPreview, draft);

        const [row] = await revisions(quote.id);
        expectIntentRow(row, quote.id, 1, revision.snapshot);
        expect(revision.snapshot_hash).toBe(row.snapshot_hash);
        expect(new Date(revision.sent_at).toISOString()).toBe(
          row.envelope.occurred_at
        );
        expect(await quoteRow(quote.id)).toEqual(
          expect.objectContaining({ status: "pending_customer" })
        );
      });

      it("freezes fractional prices, a 25% tax and shipping as exact decimals", async () => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
        const {
          data: [taxRegion],
        } = await query.graph({
          entity: "tax_region",
          fields: ["id"],
          filters: { country_code: "dk" },
        });
        await api.post(
          "/admin/tax-rates",
          {
            tax_region_id: taxRegion.id,
            name: "VAT",
            code: "VAT",
            rate: 25,
            is_default: true,
          },
          merchant
        );
        const quote = await requestQuote({ shipping: true });
        await editLine(quote, { quantity: 3, unit_price: 19.99 });
        const preview = await previewQuote(api, quote.id, merchant);

        const response = await send(quote.id, preview.edit_version);
        expect(response.status).toBe(200);
        const { snapshot } = response.data.revision;
        expect(snapshot.lines).toEqual([
          expect.objectContaining({
            quantity: "3",
            unit_price: "19.99",
            subtotal: "59.97",
            tax_total: "14.9925",
            total: "74.9625",
            tax_lines: [
              { code: "VAT", description: "VAT", rate: "25", total: "14.9925" },
            ],
          }),
        ]);
        expect(snapshot.shipping_methods).toEqual([
          expect.objectContaining({
            amount: "10",
            subtotal: "10",
            tax_total: "2.5",
            total: "12.5",
          }),
        ]);
        expect(snapshot.totals).toEqual(
          expect.objectContaining({
            item_subtotal: "59.97",
            item_tax_total: "14.9925",
            shipping_total: "12.5",
            subtotal: "69.97",
            tax_total: "17.4925",
            total: "87.4625",
          })
        );
        expectFrozenPreview(snapshot, preview.order, await draftOrder(quote.id));
        const [row] = await revisions(quote.id);
        expectIntentRow(row, quote.id, 1, snapshot);
      });

      it("refuses any change of a sent snapshot and allows the outbox state to change", async () => {
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, preview.edit_version)).status).toBe(200);
        const [row] = await revisions(quote.id);

        await expect(
          dbConnection.raw(
            `UPDATE "quote_revision" SET "snapshot" = '{}'::jsonb WHERE "id" = ?`,
            [row.id]
          )
        ).rejects.toThrow(/is a sent revision/);
        await expect(
          quoteModule().updateQuoteRevisions({ id: row.id, edit_version: 99 })
        ).rejects.toThrow(/is a sent revision/);
        await dbConnection.raw(
          `UPDATE "quote_revision" SET "attempts" = 1 WHERE "id" = ?`,
          [row.id]
        );
        const [after] = await revisions(quote.id);
        expect(after.attempts).toBe(1);
        expect(after.snapshot).toEqual(row.snapshot);
        expect(after.envelope).toEqual(row.envelope);
      });

      it("rejects an oversized quote before the send completes", async () => {
        // A line title of 22,000 three-byte characters is in the snapshot
        // twice (title and product title), so the message exceeds 128 KiB.
        await api.post(
          `/admin/products/${store.fixtures.storefront.product_id}`,
          { title: "€".repeat(22_000) },
          merchant
        );
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);

        const response = await send(quote.id, preview.edit_version);
        expect(response.status).toBe(400);
        expect(response.data.message).toMatch(
          /^The quote is too large to send\. Its document request is \d+ bytes, and the limit is 131072 bytes\./
        );
        expect(await revisions(quote.id)).toEqual([]);
        expect((await quoteRow(quote.id)).status).toBe("pending_merchant");
      });
    });

    describe("the transitions that allow a send", () => {
      it("sends from pending_merchant and customer_rejected and refuses every other status", async () => {
        const quote = await requestQuote();
        const first = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, first.edit_version)).status).toBe(200);

        // pending_customer: only the same send is answered, with its revision.
        await editLine(quote, { quantity: 4, unit_price: 20 });
        const edited = await previewQuote(api, quote.id, merchant);
        expect(edited.edit_version).toBe(first.edit_version + 1);
        const refused = await send(quote.id, edited.edit_version);
        expect(refused.status).toBe(400);
        expect(refused.data).toEqual(
          expect.objectContaining({
            type: "not_allowed",
            message: "Cannot send quote when quote status is pending_customer",
          })
        );
        expect(await revisions(quote.id)).toHaveLength(1);

        // customer_rejected: a new revision of the edited draft.
        await api.post(
          `/store/quotes/${quote.id}/reject`,
          {},
          store.headers(buyer)
        );
        const resent = await send(quote.id, edited.edit_version);
        expect(resent.status).toBe(200);
        expect(resent.data.revision).toEqual(
          expect.objectContaining({
            revision: 2,
            from_status: "customer_rejected",
          })
        );

        // accepted: refused, with no write.
        await api.post(
          `/store/quotes/${quote.id}/accept`,
          {},
          store.headers(buyer)
        );
        const afterAccept = await send(quote.id, edited.edit_version + 1);
        expect(afterAccept.status).toBe(400);
        expect(afterAccept.data.message).toBe(
          "Cannot send quote when quote status is accepted"
        );

        // merchant_rejected: refused.
        const rejectedQuote = await requestQuote();
        const rejectedPreview = await previewQuote(
          api,
          rejectedQuote.id,
          merchant
        );
        await api.post(`/admin/quotes/${rejectedQuote.id}/reject`, {}, merchant);
        const afterReject = await send(
          rejectedQuote.id,
          rejectedPreview.edit_version
        );
        expect(afterReject.status).toBe(400);
        expect(afterReject.data.message).toBe(
          "Cannot send quote when quote status is merchant_rejected"
        );

        expect(
          (await revisions(quote.id)).map((row) => [
            row.revision,
            row.from_status,
            row.event_id,
          ])
        ).toEqual([
          [1, "pending_merchant", `quote-${quote.id}-sent-r1`],
          [2, "customer_rejected", `quote-${quote.id}-sent-r2`],
        ]);
        expect(await revisions(rejectedQuote.id)).toEqual([]);
      });

      it("answers a repeated request for one send with the same revision and one intent", async () => {
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);

        // Three concurrent requests and a late retry of the same send.
        const responses = await Promise.all(
          [0, 1, 2].map(() => send(quote.id, preview.edit_version))
        );
        const retry = await send(quote.id, preview.edit_version);
        for (const response of [...responses, retry]) {
          expect(response.status).toBe(200);
        }
        const ids = new Set(
          [...responses, retry].map((response) => response.data.revision.id)
        );
        expect(ids.size).toBe(1);
        expect(retry.data.revision).toEqual(responses[0].data.revision);
        const rows = await revisions(quote.id);
        expect(rows).toHaveLength(1);
        expectIntentRow(rows[0], quote.id, 1, retry.data.revision.snapshot);
      });
    });

    describe("buyer access", () => {
      it("gives a buyer no revision, outbox or edit version data of a sent quote", async () => {
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, preview.edit_version)).status).toBe(200);
        const [row] = await revisions(quote.id);

        const buyerGet = (path: string) =>
          api.get(path, store.headers(buyer)).catch((error) => error.response);

        for (const fields of [
          "*revisions",
          "+revisions.claimed_by",
          "+edit_version",
          "+edit_fingerprint",
        ]) {
          for (const path of [
            `/store/quotes/${quote.id}?fields=${fields}`,
            `/store/quotes?fields=${fields}`,
          ]) {
            const response = await buyerGet(path);
            expect({ path, status: response.status }).toEqual({
              path,
              status: 400,
            });
            const body = JSON.stringify(response.data);
            expect(body).not.toContain(row.id);
            expect(body).not.toContain(row.snapshot_hash);
          }
        }

        const own = (await buyerGet(`/store/quotes/${quote.id}`)).data.quote;
        expect(own.id).toBe(quote.id);
        expect(own.status).toBe("pending_customer");
        expect(own).not.toHaveProperty("revisions");
        expect(own).not.toHaveProperty("edit_version");
        expect(own).not.toHaveProperty("edit_fingerprint");
        const listed = (await buyerGet("/store/quotes")).data.quotes;
        expect(listed.map((entry: any) => entry.id)).toContain(quote.id);
        for (const entry of listed) {
          expect(entry).not.toHaveProperty("revisions");
          expect(entry).not.toHaveProperty("edit_version");
        }
      });
    });

    describe("buyer accept after a send (issue #147)", () => {
      const accept = (quoteId: string) =>
        api
          .post(
            `/store/quotes/${quoteId}/accept?fields=+draft_order.is_draft_order`,
            {},
            store.headers(buyer)
          )
          .catch((error) => error.response);

      const lines = (order: any) =>
        order.items.map((item: any) => [item.quantity, item.unit_price]);

      it("refuses a draft that the merchant changed after the send, and accepts it after a new send", async () => {
        const quote = await requestQuote();
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const reviewed = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, reviewed.edit_version)).status).toBe(200);

        // The merchant edits the sent draft through the Admin order edit.
        expect(
          (await editLine(quote, { quantity: 3, unit_price: 30 })).status
        ).toBe(200);

        const refused = await accept(quote.id);
        expect(refused.status).toBe(409);
        expect(refused.data).toEqual({
          type: "conflict",
          code: "invalid_state_error",
          message: QUOTE_CHANGED_AFTER_SEND_MESSAGE,
        });
        expect((await quoteRow(quote.id)).status).toBe("pending_customer");
        const draft = (
          await api.get(
            `/admin/orders/${quote.draft_order_id}?fields=id,is_draft_order,status`,
            merchant
          )
        ).data.order;
        expect(draft.is_draft_order).toBe(true);
        expect(draft.status).toBe("draft");

        // The buyer rejects, and the merchant sends the edited draft.
        await api.post(
          `/store/quotes/${quote.id}/reject`,
          {},
          store.headers(buyer)
        );
        const edited = await previewQuote(api, quote.id, merchant);
        const resent = await send(quote.id, edited.edit_version);
        expect(resent.status).toBe(200);
        expect(resent.data.revision.revision).toBe(2);
        expect(resent.data.revision.snapshot.lines).toEqual([
          expect.objectContaining({ quantity: "3", unit_price: "30" }),
        ]);

        const accepted = await accept(quote.id);
        expect(accepted.status).toBe(200);
        expect(accepted.data.quote.status).toBe("accepted");
        expect(accepted.data.quote.draft_order.is_draft_order).toBe(false);
        expect(lines(accepted.data.quote.draft_order)).toEqual([[3, 30]]);
      });

      it("accepts a sent draft that did not change", async () => {
        const quote = await requestQuote();
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const reviewed = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, reviewed.edit_version)).status).toBe(200);

        const accepted = await accept(quote.id);
        expect(accepted.status).toBe(200);
        expect(accepted.data.quote.status).toBe("accepted");
        expect(accepted.data.quote.draft_order.is_draft_order).toBe(false);
        expect(lines(accepted.data.quote.draft_order)).toEqual([[2, 24]]);
      });
    });

    describe("edits and the edit version", () => {
      it("creates revision 2 with the changed quantity and price and keeps revision 1 frozen", async () => {
        const quote = await requestQuote();
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const first = await previewQuote(api, quote.id, merchant);
        expect((await send(quote.id, first.edit_version)).status).toBe(200);
        const [revisionOne] = await revisions(quote.id);

        await api.post(
          `/store/quotes/${quote.id}/reject`,
          {},
          store.headers(buyer)
        );
        await editLine(quote, { quantity: 5, unit_price: 21.5 });
        const second = await previewQuote(api, quote.id, merchant);
        expect(second.edit_version).toBe(first.edit_version + 1);
        const response = await send(quote.id, second.edit_version);
        expect(response.status).toBe(200);
        expect(response.data.revision.snapshot.lines).toEqual([
          expect.objectContaining({
            quantity: "5",
            unit_price: "21.5",
            total: "107.5",
          }),
        ]);
        expectFrozenPreview(
          response.data.revision.snapshot,
          second.order,
          await draftOrder(quote.id)
        );

        const rows = await revisions(quote.id);
        expect(rows.map((row) => row.revision)).toEqual([1, 2]);
        expect(rows[0]).toEqual(revisionOne);
        expect(rows[0].snapshot.lines[0]).toEqual(
          expect.objectContaining({ quantity: "2", unit_price: "24" })
        );
        expectIntentRow(rows[1], quote.id, 2, response.data.revision.snapshot);
        expect(rows[1].edit_version).toBe(second.edit_version);
      });

      it("refuses a stale edit version with 409 and writes no intent", async () => {
        const quote = await requestQuote();
        const reviewed = await previewQuote(api, quote.id, merchant);
        await editLine(quote, { quantity: 2, unit_price: 30 });

        const stale = await send(quote.id, reviewed.edit_version);
        expect(stale.status).toBe(409);
        expect(stale.data).toEqual({
          type: "conflict",
          code: "invalid_state_error",
          message: QUOTE_CHANGED_MESSAGE,
        });
        const unknown = await send(quote.id, reviewed.edit_version + 5);
        expect(unknown.status).toBe(409);
        expect(await revisions(quote.id)).toEqual([]);
        expect(await quoteRow(quote.id)).toEqual({
          status: "pending_merchant",
          edit_version: reviewed.edit_version,
        });

        // A new review gives the next version, and the send freezes the edit.
        const fresh = await previewQuote(api, quote.id, merchant);
        expect(fresh.edit_version).toBe(reviewed.edit_version + 1);
        const sent = await send(quote.id, fresh.edit_version);
        expect(sent.status).toBe(200);
        expect(sent.data.revision.snapshot.lines[0].unit_price).toBe("30");
      });

      it("waits for an edit that holds the draft order lock, and gives up with 409 after the wait", async () => {
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);
        const locking = getContainer().resolve<ILockingModule>(Modules.LOCKING);
        // The key and the owner of a running core order edit workflow.
        const edit = { ownerId: "q1-test-order-edit" };
        await locking.acquire(quote.draft_order_id, { ...edit, expire: 30 });
        try {
          const started = Date.now();
          const busy = await send(quote.id, preview.edit_version);
          expect(busy.status).toBe(409);
          expect(busy.data.message).toBe(QUOTE_DRAFT_BUSY_MESSAGE);
          expect(Date.now() - started).toBeGreaterThanOrEqual(
            QUOTE_DRAFT_LOCK.waitMs
          );
          expect(await revisions(quote.id)).toEqual([]);

          // A send that starts during the edit commits after the edit ends.
          const waiting = send(quote.id, preview.edit_version);
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          expect(await revisions(quote.id)).toEqual([]);
          await locking.release(quote.draft_order_id, edit);
          const sent = await waiting;
          expect(sent.status).toBe(200);
          expect(sent.data.revision.revision).toBe(1);
        } finally {
          await locking.release(quote.draft_order_id, edit);
        }
      });

      it("keeps the version for an unchanged draft and gives a reverted draft the acknowledged snapshot", async () => {
        const quote = await requestQuote();
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const reviewed = await previewQuote(api, quote.id, merchant);
        expect((await previewQuote(api, quote.id, merchant)).edit_version).toBe(
          reviewed.edit_version
        );

        // An edit and its reversal with no review between them.
        await editLine(quote, { quantity: 2, unit_price: 31 });
        await editLine(quote, { quantity: 2, unit_price: 24 });
        const sent = await send(quote.id, reviewed.edit_version);
        expect(sent.status).toBe(200);
        expectFrozenPreview(
          sent.data.revision.snapshot,
          reviewed.order,
          await draftOrder(quote.id)
        );
      });

      it("ends a price update that races a send in the acknowledged snapshot or a conflict with no intent", async () => {
        const quote = await requestQuote();
        const outcomes = { sent: 0, conflict: 0 };
        let price = 24;
        for (let round = 0; round < 10; round++) {
          const acknowledged = await previewQuote(api, quote.id, merchant);
          const acknowledgedPrice =
            acknowledged.order.items[0].raw_unit_price.value;
          const before = await revisions(quote.id);
          price += 1;
          const update = () => editLine(quote, { quantity: 2, unit_price: price });
          const delay = (ms: number) =>
            new Promise((resolve) => setTimeout(resolve, ms));
          // Alternate which request starts first.
          const [sendResult, updateResult] = await Promise.allSettled(
            round % 2
              ? [
                  delay(40).then(() => send(quote.id, acknowledged.edit_version)),
                  update(),
                ]
              : [
                  send(quote.id, acknowledged.edit_version),
                  delay(5).then(update),
                ]
          );
          expect(updateResult.status).toBe("fulfilled");
          expect(sendResult.status).toBe("fulfilled");
          const response = (sendResult as PromiseFulfilledResult<any>).value;
          const after = await revisions(quote.id);
          if (response.status === 200) {
            outcomes.sent += 1;
            expect(after).toHaveLength(before.length + 1);
            const frozen = after[after.length - 1];
            expect(frozen.snapshot.lines[0].unit_price).toBe(acknowledgedPrice);
            expect(frozen.snapshot).toEqual(response.data.revision.snapshot);
            expect(frozen.edit_version).toBe(acknowledged.edit_version);
            // The buyer rejects, so the next round can send again.
            await api.post(
              `/store/quotes/${quote.id}/reject`,
              {},
              store.headers(buyer)
            );
          } else {
            outcomes.conflict += 1;
            expect(response.status).toBe(409);
            expect(after).toEqual(before);
          }
        }
        // The run log records the split for the Q1 evidence.
        console.log(`Q1_RACE_OUTCOMES ${JSON.stringify(outcomes)}`);
        expect(outcomes.sent + outcomes.conflict).toBe(10);
        // Every frozen revision keeps the price that its review showed.
        const rows = await revisions(quote.id);
        expect(new Set(rows.map((row) => row.edit_version)).size).toBe(
          rows.length
        );
      });
    });

    describe("commit and compensation", () => {
      it("leaves no status, revision or intent when the revision insert fails after the status update", async () => {
        const quote = await requestQuote();
        const preview = await previewQuote(api, quote.id, merchant);
        // The trigger reads the quote status inside the send transaction and
        // then fails the insert, as a database error after the status write.
        await dbConnection.raw(`
          CREATE FUNCTION q1_fail_revision_insert() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            RAISE EXCEPTION 'Q1 forced failure after status %',
              (SELECT "status" FROM "quote" WHERE "id" = NEW."quote_id");
          END;
          $$;
          CREATE TRIGGER q1_fail_revision_insert BEFORE INSERT ON "quote_revision"
            FOR EACH ROW EXECUTE FUNCTION q1_fail_revision_insert();
        `);
        try {
          const { errors } = await merchantSendQuoteWorkflow(
            getContainer()
          ).run({
            input: { quote_id: quote.id, edit_version: preview.edit_version },
            throwOnError: false,
          });
          expect(errors[0].error.message).toContain(
            "Q1 forced failure after status pending_customer"
          );
          const response = await send(quote.id, preview.edit_version);
          expect(response.status).toBe(500);
          expect(await revisions(quote.id)).toEqual([]);
          expect((await quoteRow(quote.id)).status).toBe("pending_merchant");
        } finally {
          await dbConnection.raw(`
            DROP TRIGGER IF EXISTS q1_fail_revision_insert ON "quote_revision";
            DROP FUNCTION IF EXISTS q1_fail_revision_insert();
          `);
        }
        // The same send succeeds once the database accepts the insert.
        const sent = await send(quote.id, preview.edit_version);
        expect(sent.status).toBe(200);
        expect(sent.data.revision.revision).toBe(1);
      });

      it("undoes an unclaimed send when a later step fails, and keeps a claimed send", async () => {
        const unclaimed = await requestQuote();
        const unclaimedPreview = await previewQuote(api, unclaimed.id, merchant);
        const first = await failAfterSendWorkflow(getContainer()).run({
          input: {
            quote_id: unclaimed.id,
            edit_version: unclaimedPreview.edit_version,
            claim: false,
          },
          throwOnError: false,
        });
        expect(first.errors[0].error.message).toBe(
          "Q1 deliberate failure after the send"
        );
        expect(await revisions(unclaimed.id)).toEqual([]);
        expect((await quoteRow(unclaimed.id)).status).toBe("pending_merchant");

        const claimed = await requestQuote();
        const claimedPreview = await previewQuote(api, claimed.id, merchant);
        const second = await failAfterSendWorkflow(getContainer()).run({
          input: {
            quote_id: claimed.id,
            edit_version: claimedPreview.edit_version,
            claim: true,
          },
          throwOnError: false,
        });
        expect(second.errors[0].error.message).toBe(
          "Q1 deliberate failure after the send"
        );
        // A publisher may already have sent the claimed intent, so the send
        // stays committed and a retry returns its revision.
        const [kept] = await revisions(claimed.id);
        expect(kept).toEqual(
          expect.objectContaining({
            revision: 1,
            claimed_by: "q1-test-publisher",
            attempts: 1,
          })
        );
        expect((await quoteRow(claimed.id)).status).toBe("pending_customer");
        const retry = await send(claimed.id, claimedPreview.edit_version);
        expect(retry.status).toBe(200);
        expect(retry.data.revision.id).toBe(kept.id);
      });
    });
  },
});
