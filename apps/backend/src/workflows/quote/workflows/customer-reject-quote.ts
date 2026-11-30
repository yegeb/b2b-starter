import { useRemoteQueryStep } from "@medusajs/core-flows";
import { createWorkflow } from "@medusajs/framework/workflows-sdk";
import { QueryQuote } from "../../../types";
import { validateCustomerQuoteRejectionStep } from "../steps/validate-customer-quote-rejection";
import { updateQuotesWorkflow } from "./update-quote";

/*
  A workflow that rejects a quote by a customer. 
  
  Once the customer rejects the quote, the decision then turns to the merchant to perform
  any further adjustments, or let it remain in a rejected state. The customer can reject
  only a quote that the merchant sent (pending_customer).
*/
export const customerRejectQuoteWorkflow = createWorkflow(
  "customer-reject-quote",
  function (input: { quote_id: string }) {
    const quote: QueryQuote = useRemoteQueryStep({
      entry_point: "quote",
      fields: ["id", "status"],
      variables: { id: input.quote_id },
      list: false,
      throw_if_key_not_found: true,
    });

    validateCustomerQuoteRejectionStep({ quote });

    updateQuotesWorkflow.runAsStep({
      input: [
        {
          id: input.quote_id,
          status: "customer_rejected",
        },
      ],
    });
  }
);
