import {
  confirmOrderEditRequestWorkflow,
  useRemoteQueryStep,
} from "@medusajs/core-flows";
import { OrderStatus } from "@medusajs/framework/utils";
import { createWorkflow } from "@medusajs/framework/workflows-sdk";
import { updateOrderWorkflow } from "../../order/workflows/update-order";
import {
  acquireQuoteDraftLockStep,
  releaseQuoteDraftLockStep,
} from "../steps/quote-draft-lock";
import { readQuoteSnapshotStep } from "../steps/read-quote-snapshot";
import { assertQuoteSentSnapshotStep } from "../steps/send-quote-revision";
import { validateQuoteAcceptanceStep } from "../steps/validate-quote-acceptance";
import { updateQuotesWorkflow } from "./update-quote";

/*
  A workflow that accepts a quote by a customer. 
  
  Once the customer accepts the quote, any staged changes made on the draft order is then committed.
  The draft order is then converted to an actual order ready for processing.

  The workflow holds the draft order lock from the check to the order
  conversion, so no order edit runs in between (issue #147). Under the lock,
  the draft must still have the content of the last sent revision. A draft
  that the merchant changed after the send fails with `CONFLICT`, and nothing
  is written. The order edit workflows that run as steps here skip their own
  lock, because a lock step runs only in the top workflow.
*/
export const customerAcceptQuoteWorkflow = createWorkflow(
  "customer-accept-quote",
  function (input: { quote_id: string; customer_id: string }) {
    const quote = useRemoteQueryStep({
      entry_point: "quote",
      fields: ["id", "draft_order_id", "status"],
      variables: { id: input.quote_id },
      list: false,
      throw_if_key_not_found: true,
    });

    validateQuoteAcceptanceStep({ quote });

    const lock = acquireQuoteDraftLockStep({
      draft_order_id: quote.draft_order_id,
    });
    const draft = readQuoteSnapshotStep({
      draft_order_id: quote.draft_order_id,
    });
    assertQuoteSentSnapshotStep({
      quote_id: input.quote_id,
      snapshot: draft.snapshot,
    });

    updateQuotesWorkflow.runAsStep({
      input: [{ id: input.quote_id, status: "accepted" }],
    });

    confirmOrderEditRequestWorkflow.runAsStep({
      input: {
        order_id: quote.draft_order_id,
        confirmed_by: input.customer_id,
      },
    });

    updateOrderWorkflow.runAsStep({
      input: {
        id: quote.draft_order_id,
        is_draft_order: false,
        status: OrderStatus.PENDING,
      },
    });

    releaseQuoteDraftLockStep(lock);
  }
);
