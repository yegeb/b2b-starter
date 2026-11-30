import { useQueryGraphStep } from "@medusajs/core-flows";
import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type { SendQuoteRevisionResult } from "../../../modules/quote/service";
import {
  acquireQuoteDraftLockStep,
  releaseQuoteDraftLockStep,
} from "../steps/quote-draft-lock";
import { readQuoteSnapshotStep } from "../steps/read-quote-snapshot";
import { sendQuoteRevisionStep } from "../steps/send-quote-revision";

export type MerchantSendQuoteInput = {
  quote_id: string;
  /** The edit version of the merchant preview that the merchant reviewed. */
  edit_version: number;
};

type SendQuoteSource = { id: string; draft_order_id: string };

/*
  A workflow that sends a quote to the customer (CMPE 48A task Q1).

  A merchant edits the quote through the order edit of its draft order, opens
  the merchant preview and sends the reviewed edit version. The workflow:

  1. Takes the draft order lock that every order edit workflow takes.
  2. Reads the order change preview and builds the buyer-visible snapshot.
  3. In one quote module transaction, checks the status and the edit version,
     allocates the next revision, sets `pending_customer` and stores the
     frozen snapshot with its `quote.document.requested` intent. This
     transaction is the only owner of the transitions that allow a send.
  4. Releases the lock. The worker publishes the intent later.

  A send from `pending_merchant` or `customer_rejected` creates a revision. A
  repeated request for a committed send returns the same revision. A stale
  edit version fails with `CONFLICT` and writes nothing.
*/
export const merchantSendQuoteWorkflow = createWorkflow(
  "merchant-send-quote",
  function (input: MerchantSendQuoteInput) {
    const { data: quotes } = useQueryGraphStep({
      entity: "quote",
      fields: ["id", "draft_order_id"],
      filters: { id: input.quote_id },
      options: { throwIfKeyNotFound: true },
    });
    const quote = transform(
      { quotes },
      ({ quotes }) => quotes[0] as SendQuoteSource
    );

    const lock = acquireQuoteDraftLockStep({
      draft_order_id: quote.draft_order_id,
    });
    const draft = readQuoteSnapshotStep({
      draft_order_id: quote.draft_order_id,
    });
    const sent = sendQuoteRevisionStep({
      quote_id: input.quote_id,
      edit_version: input.edit_version,
      snapshot: draft.snapshot,
    });
    releaseQuoteDraftLockStep(lock);

    return new WorkflowResponse<SendQuoteRevisionResult>(sent);
  }
);
