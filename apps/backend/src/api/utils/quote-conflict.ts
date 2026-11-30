import type { MedusaResponse } from "@medusajs/framework";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * Answer a quote conflict with 409 and its own message (task Q1).
 *
 * Medusa's error handler replaces the message of every `CONFLICT` error with
 * a generic text about idempotency keys. The merchant send and preview and
 * the buyer accept use it, so the merchant or the buyer reads that the quote
 * changed and what to do next. Any other error goes to the error handler
 * unchanged.
 */
export const respondToQuoteConflict = (
  error: unknown,
  res: MedusaResponse
): boolean => {
  if (
    !MedusaError.isMedusaError(error) ||
    error.type !== MedusaError.Types.CONFLICT
  ) {
    return false;
  }
  res.status(409).json({
    type: MedusaError.Types.CONFLICT,
    // The code that Medusa's error handler sets for a conflict.
    code: "invalid_state_error",
    message: error.message,
  });
  return true;
};
