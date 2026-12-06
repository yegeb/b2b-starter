// A production build of Next.js hides the message of an error that a server
// action throws. The client then gets React's placeholder, "Minified React
// error #441", instead of the message (#278). So the checkout server actions
// return the message for the buyer as a value, and the checkout components
// show a generic message for an error that an action throws.
//
// The checkout components import this module too, so it reads the status of
// the SDK's FetchError without importing the SDK into the client bundle.

/** The result of a checkout server action: `error` is set when it failed. */
export type CheckoutActionResult = { error?: string }

export const BUSY_MESSAGE = "The server is busy. Try again in a moment."
export const GENERIC_MESSAGE = "Something went wrong. Try again in a moment."
export const MISSING_CART_MESSAGE =
  "We could not find your cart. Reload the page and try again."

// The load balancer answers 502 or 504 when the API does not answer in time,
// and the Store API admission gate answers 503 under overload (#275). A retry
// can succeed for each of them.
const BUSY_STATUSES = new Set([429, 502, 503, 504])

/**
 * Returns the message to show the buyer for an error of a Store API request.
 * The API explains a refused request (4xx) to the buyer, for example "Cart is
 * pending approval". Other failures describe the server and are logged
 * instead.
 */
export const checkoutErrorMessage = (error: unknown): string => {
  const status = (error as { status?: unknown } | null)?.status

  if (error instanceof Error && typeof status === "number") {
    if (BUSY_STATUSES.has(status)) {
      return BUSY_MESSAGE
    }

    if (status >= 400 && status < 500 && error.message) {
      return error.message
    }
  }

  return GENERIC_MESSAGE
}

/** Logs a failed checkout request and returns its result for the buyer. */
export const checkoutFailure = (
  action: string,
  error: unknown
): Required<CheckoutActionResult> => {
  console.error(`Checkout action ${action} failed:`, error)

  return { error: checkoutErrorMessage(error) }
}
