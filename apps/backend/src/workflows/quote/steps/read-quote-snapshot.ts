import type { IOrderModuleService } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import type { QuoteDocumentSnapshot } from "../../../modules/publication/envelopes";
import { buildQuoteDocumentSnapshot } from "../../../modules/quote/snapshot";

export type QuoteDraftSnapshot = {
  /** The order change preview, as `GET /admin/orders/:id/preview` returns it. */
  preview: Record<string, unknown>;
  snapshot: QuoteDocumentSnapshot;
};

/**
 * Read the order change preview of a quote's draft order and build its
 * buyer-visible snapshot (task Q1). The merchant preview and the merchant
 * send run this step while they hold the draft order lock, so the snapshot
 * and the preview come from one state of the draft.
 */
export const readQuoteSnapshotStep = createStep(
  "read-quote-snapshot",
  async (input: { draft_order_id: string }, { container }) => {
    const orderModule = container.resolve<IOrderModuleService>(Modules.ORDER);
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const preview = (await orderModule.previewOrderChange(
      input.draft_order_id
    )) as unknown as Record<string, unknown>;
    const {
      data: [order],
    } = await query.graph(
      {
        entity: "order",
        fields: ["id", "currency_code", "display_id"],
        filters: { id: input.draft_order_id },
      },
      { throwIfKeyNotFound: true }
    );
    const snapshot = buildQuoteDocumentSnapshot({ order, preview });
    return new StepResponse<QuoteDraftSnapshot>({ preview, snapshot });
  }
);
