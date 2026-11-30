import { useQueryGraphStep } from "@medusajs/core-flows";
import { MedusaError } from "@medusajs/framework/utils";
import {
  createStep,
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { QUOTE_SENDABLE_STATUSES } from "../../../modules/quote/models";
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

/** A repeated send of a sent quote can still return its revision. */
const SEND_REQUEST_STATUSES: readonly string[] = [
  ...QUOTE_SENDABLE_STATUSES,
  "pending_customer",
];

type SendQuoteSource = { id: string; status: string; draft_order_id: string };

const validateQuoteSendStep = createStep(
  "validate-quote-send",
  async function ({ quote }: { quote: SendQuoteSource }) {
    if (!SEND_REQUEST_STATUSES.includes(quote.status)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot send quote when quote status is ${quote.status}`
      );
    }
  }
);

/*
  A workflow that sends a quote to the customer (CMPE 48A task Q1).

  A merchant edits the quote through the order edit of its draft order, opens
  the merchant preview and sends the reviewed edit version. The workflow:

  1. Refuses a quote that is accepted or rejected by the merchant.
  2. Takes the draft order lock that every order edit workflow takes.
  3. Reads the order change preview and builds the buyer-visible snapshot.
  4. In one quote module transaction, checks the status and the edit version,
     allocates the next revision, sets `pending_customer` and stores the
     frozen snapshot with its `quote.document.requested` intent.
  5. Releases the lock. The worker publishes the intent later.

  A send from `pending_merchant` or `customer_rejected` creates a revision. A
  repeated request for a committed send returns the same revision. A stale
  edit version fails with `CONFLICT` and writes nothing.
*/
export const merchantSendQuoteWorkflow = createWorkflow(
  "merchant-send-quote",
  function (input: MerchantSendQuoteInput) {
    const { data: quotes } = useQueryGraphStep({
      entity: "quote",
      fields: ["id", "status", "draft_order_id"],
      filters: { id: input.quote_id },
      options: { throwIfKeyNotFound: true },
    });
    const quote = transform(
      { quotes },
      ({ quotes }) => quotes[0] as SendQuoteSource
    );

    validateQuoteSendStep({ quote });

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
