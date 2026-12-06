import { FetchError } from "@medusajs/js-sdk"
import { describe, expect, it } from "vitest"
import {
  BUSY_MESSAGE,
  checkoutErrorMessage,
  GENERIC_MESSAGE,
} from "./checkout-error"

describe("checkoutErrorMessage", () => {
  it.each([429, 502, 503, 504])(
    "asks the buyer to retry a request refused with %i",
    (status) => {
      expect(checkoutErrorMessage(new FetchError("Busy", "Busy", status))).toBe(
        BUSY_MESSAGE
      )
    }
  )

  it("passes on the backend message of a refused request", () => {
    expect(
      checkoutErrorMessage(
        new FetchError("Cart is pending approval", "Bad Request", 400)
      )
    ).toBe("Cart is pending approval")
  })

  it.each([
    ["a server error", new FetchError("relation missing", "Error", 500)],
    ["a request without a response", new TypeError("fetch failed")],
    ["a value that is not an error", "unexpected"],
    ["no value", undefined],
  ])("hides the details of %s", (_name, error) => {
    expect(checkoutErrorMessage(error)).toBe(GENERIC_MESSAGE)
  })
})
