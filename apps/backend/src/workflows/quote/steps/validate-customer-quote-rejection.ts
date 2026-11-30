import { MedusaError } from "@medusajs/framework/utils";
import { createStep } from "@medusajs/framework/workflows-sdk";
import { QueryQuote } from "../../../types";

/**
 * A buyer can reject only a quote that the merchant sent (issue #143). A
 * rejected quote is `customer_rejected`, which allows a new merchant send, so
 * a rejection of an unsent or accepted quote would reopen it.
 */
export const validateCustomerQuoteRejectionStep = createStep(
  "validate-customer-quote-rejection",
  async function ({ quote }: { quote: QueryQuote }) {
    if (quote.status !== "pending_customer") {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot reject quote when quote status is ${quote.status}`
      );
    }
  }
);
