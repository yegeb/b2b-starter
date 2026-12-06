import { checkoutErrorMessage } from "@/lib/util/checkout-error"
import { unstable_rethrow } from "next/navigation"

/** The result of a read for the checkout page. */
export type CheckoutRead<T> =
  | { ok: true; data: T }
  | { ok: false; error: string }

/**
 * Runs a Store API read while the checkout page renders. A failed read, such
 * as the API's 503 when it is busy (#275), is logged and returned as the
 * message for the buyer. The page then shows the message with a way to retry
 * instead of "Page not found" or a missing form (#279).
 */
export const readForCheckout = async <T>(
  read: string,
  load: () => Promise<T>
): Promise<CheckoutRead<T>> => {
  try {
    return { ok: true, data: await load() }
  } catch (error) {
    // Let Next.js handle its own control flow, such as a redirect.
    unstable_rethrow(error)
    console.error(`Checkout read ${read} failed:`, error)

    return { ok: false, error: checkoutErrorMessage(error) }
  }
}
