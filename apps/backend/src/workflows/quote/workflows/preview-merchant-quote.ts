import { useQueryGraphStep } from "@medusajs/core-flows";
import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  acquireQuoteDraftLockStep,
  releaseQuoteDraftLockStep,
} from "../steps/quote-draft-lock";
import { readQuoteSnapshotStep } from "../steps/read-quote-snapshot";
import { observeQuoteEditStep } from "../steps/send-quote-revision";

export type MerchantQuotePreview = {
  /** The order change preview of the draft order. */
  order: Record<string, unknown>;
  /** The edit version to send with this preview. */
  edit_version: number;
};

/*
  A workflow that returns the merchant preview of a quote with its edit
  version (CMPE 48A task Q1).

  Under the draft order lock it reads the order change preview, builds the
  buyer-visible snapshot and records the snapshot hash on the quote. A new
  hash raises the edit version by one. The merchant sends the returned
  version, and the send refuses it if the draft changed in the meantime.
*/
export const previewMerchantQuoteWorkflow = createWorkflow(
  "preview-merchant-quote",
  function (input: { quote_id: string }) {
    const { data: quotes } = useQueryGraphStep({
      entity: "quote",
      fields: ["id", "draft_order_id"],
      filters: { id: input.quote_id },
      options: { throwIfKeyNotFound: true },
    });
    const quote = transform(
      { quotes },
      ({ quotes }) => quotes[0] as { id: string; draft_order_id: string }
    );

    const lock = acquireQuoteDraftLockStep({
      draft_order_id: quote.draft_order_id,
    });
    const draft = readQuoteSnapshotStep({
      draft_order_id: quote.draft_order_id,
    });
    const observed = observeQuoteEditStep({
      quote_id: input.quote_id,
      snapshot: draft.snapshot,
    });
    releaseQuoteDraftLockStep(lock);

    const result = transform(
      { draft, observed },
      ({ draft, observed }): MerchantQuotePreview => ({
        order: draft.preview,
        edit_version: observed.edit_version,
      })
    );
    return new WorkflowResponse(result);
  }
);
