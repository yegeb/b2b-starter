import { sdk } from "@/lib/config"
import {
  addToCart,
  addToCartBulk,
  placeOrder,
  retrieveCart,
  retrieveCartOrThrow,
  setContactDetails,
  setShippingAddress,
  setShippingMethod,
} from "@/lib/data/cart"
import { getCartId, setCartId } from "@/lib/data/cookies"
import { retrieveCustomer, retrieveCustomerOrThrow } from "@/lib/data/customer"
import { getRegion } from "@/lib/data/regions"
import { BUSY_MESSAGE, GENERIC_MESSAGE } from "@/lib/util/checkout-error"
import { addLineItemsBulk } from "@/lib/util/server-cart"
import { FetchError } from "@medusajs/js-sdk"
import { revalidateTag } from "next/cache"
import { redirect } from "next/navigation"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/config", () => ({
  sdk: {
    client: { fetch: vi.fn() },
    store: {
      cart: {
        create: vi.fn(),
        createLineItem: vi.fn(),
        addShippingMethod: vi.fn(),
        complete: vi.fn(),
        update: vi.fn(),
      },
    },
  },
}))
vi.mock("@/lib/util/server-cart", () => ({ addLineItemsBulk: vi.fn() }))
vi.mock("@/lib/data/cookies", () => ({
  getAuthHeaders: vi.fn(async () => ({})),
  getCacheOptions: vi.fn(async () => ({})),
  getCacheTag: vi.fn(async () => "carts-tag"),
  getCartId: vi.fn(async () => "cart_1"),
  removeCartId: vi.fn(),
  setCartId: vi.fn(),
}))
vi.mock("@/lib/data/customer", () => ({
  retrieveCustomer: vi.fn(),
  retrieveCustomerOrThrow: vi.fn(),
}))
vi.mock("@/lib/data/regions", () => ({ getRegion: vi.fn() }))
vi.mock("@vercel/analytics/server", () => ({ track: vi.fn() }))
vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }))
vi.mock("next/navigation", () => ({ redirect: vi.fn() }))

// The backend refuses items for a cart that waits for approval with this
// response (apps/backend/src/workflows/hooks/validate-add-to-cart.ts).
const pendingApproval = () =>
  new FetchError("Cart is pending approval", "Bad Request", 400)

const addOne = () =>
  addToCart({ variantId: "variant_1", quantity: 1, countryCode: "dk" })
const addBulk = () =>
  addToCartBulk({
    lineItems: [
      { variant_id: "variant_1", quantity: 1 },
      { variant_id: "variant_2", quantity: 2 },
    ],
    countryCode: "dk",
  })

const actions = [
  {
    name: "addToCart",
    add: addOne,
    request: () => vi.mocked(sdk.store.cart.createLineItem),
  },
  {
    name: "addToCartBulk",
    add: addBulk,
    request: () => vi.mocked(addLineItemsBulk),
  },
]

beforeEach(() => {
  vi.mocked(getRegion).mockResolvedValue({ id: "reg_1" } as never)
  vi.mocked(sdk.client.fetch).mockResolvedValue({
    cart: { id: "cart_1", region_id: "reg_1" },
  } as never)
})

describe.each(actions)("$name", ({ add, request }) => {
  it("returns the pending approval rejection instead of throwing it", async () => {
    request().mockRejectedValue(pendingApproval())

    await expect(add()).resolves.toEqual({
      error: {
        code: "cart_pending_approval",
        message: "Cart is pending approval",
      },
    })
  })

  it("returns no error when the backend accepts the items", async () => {
    request().mockResolvedValue({} as never)

    await expect(add()).resolves.toEqual({})
  })

  it("throws any other refusal", async () => {
    request().mockRejectedValue(
      new FetchError("Variant is out of stock", "Bad Request", 400)
    )

    await expect(add()).rejects.toThrowError("Variant is out of stock")
  })
})

describe("addToCart", () => {
  it("asks only for the cart ID", async () => {
    vi.mocked(sdk.store.cart.createLineItem).mockResolvedValue({} as never)

    await addOne()

    expect(sdk.store.cart.createLineItem).toHaveBeenCalledWith(
      "cart_1",
      { variant_id: "variant_1", quantity: 1 },
      { fields: "id" },
      {}
    )
  })
})

describe("setShippingMethod", () => {
  it("asks only for the cart ID and revalidates the cart", async () => {
    vi.mocked(sdk.store.cart.addShippingMethod).mockResolvedValue({
      cart: { id: "cart_1" },
    } as never)

    await setShippingMethod({ cartId: "cart_1", shippingMethodId: "so_1" })

    expect(sdk.store.cart.addShippingMethod).toHaveBeenCalledWith(
      "cart_1",
      { option_id: "so_1" },
      { fields: "id" },
      {}
    )
    expect(revalidateTag).toHaveBeenCalledWith("carts-tag", { expire: 0 })
  })

  it("returns the refusal of the backend instead of throwing it", async () => {
    vi.mocked(sdk.store.cart.addShippingMethod).mockRejectedValue(
      new FetchError("No delivery", "Bad Request", 400)
    )

    await expect(
      setShippingMethod({ cartId: "cart_1", shippingMethodId: "so_1" })
    ).resolves.toEqual({ error: "No delivery" })
    expect(revalidateTag).not.toHaveBeenCalled()
  })
})

// A production build hides the message of an error that a server action
// throws, so the checkout actions return each failure as a value (#278).
describe("checkout action failures", () => {
  const overloaded = () =>
    new FetchError("Service Unavailable", "Service Unavailable", 503)

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {})
  })

  it("returns a busy message when the Store API refuses a delivery method", async () => {
    vi.mocked(sdk.store.cart.addShippingMethod).mockRejectedValue(overloaded())

    await expect(
      setShippingMethod({ cartId: "cart_1", shippingMethodId: "so_1" })
    ).resolves.toEqual({ error: BUSY_MESSAGE })
  })

  it("returns a busy message when the load balancer times out an order", async () => {
    vi.mocked(sdk.store.cart.complete).mockRejectedValue(
      new FetchError("Gateway Timeout", "Gateway Timeout", 504)
    )

    await expect(placeOrder("cart_1")).resolves.toEqual({
      error: BUSY_MESSAGE,
    })
    expect(redirect).not.toHaveBeenCalled()
  })

  it("returns the reason of a cart that the backend did not complete", async () => {
    vi.mocked(sdk.store.cart.complete).mockResolvedValue({
      type: "cart",
      cart: { id: "cart_1" },
      error: { message: "Payment authorization failed", name: "", type: "" },
    } as never)

    await expect(placeOrder("cart_1")).resolves.toEqual({
      error: "Payment authorization failed",
    })
  })

  it("redirects to the confirmation of a placed order", async () => {
    vi.mocked(sdk.store.cart.complete).mockResolvedValue({
      type: "order",
      order: { id: "order_1", shipping_address: { country_code: "DK" } },
    } as never)

    await placeOrder("cart_1")

    expect(sdk.store.cart.complete).toHaveBeenCalledWith(
      "cart_1",
      { fields: "id,*shipping_address" },
      {}
    )
    expect(redirect).toHaveBeenCalledWith("/dk/order/confirmed/order_1")
  })

  it("does not show the buyer the error of a failed request", async () => {
    vi.mocked(sdk.store.cart.update).mockRejectedValue(
      new TypeError("fetch failed")
    )

    const form = new FormData()
    form.set("email", "ada@company-a.test")

    await expect(setContactDetails(form)).resolves.toEqual({
      error: GENERIC_MESSAGE,
    })
  })
})

// The API answers 503 when its Store API gate is full (#275).
const busy = () =>
  new FetchError(
    "The server is busy. Try again in a moment.",
    "Service Unavailable",
    503
  )

describe.each(actions)("$name when the API is busy", ({ add, request }) => {
  it("keeps the shopper's cart when the cart read fails", async () => {
    vi.mocked(sdk.client.fetch).mockRejectedValue(busy())

    await expect(add()).rejects.toThrowError("The server is busy")
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(setCartId).not.toHaveBeenCalled()
    expect(request()).not.toHaveBeenCalled()
  })

  it("creates no cart without the company when the customer read fails", async () => {
    vi.mocked(sdk.client.fetch).mockRejectedValue(
      new FetchError("Cart not found", "Not Found", 404)
    )
    vi.mocked(retrieveCustomerOrThrow).mockRejectedValue(busy())

    await expect(add()).rejects.toThrowError("The server is busy")
    expect(sdk.store.cart.create).not.toHaveBeenCalled()
    expect(setCartId).not.toHaveBeenCalled()
  })

  it("creates a new cart for the company when the old one is gone", async () => {
    vi.mocked(sdk.client.fetch)
      .mockRejectedValueOnce(new FetchError("Cart not found", "Not Found", 404))
      .mockResolvedValue({
        cart: { id: "cart_2", region_id: "reg_1" },
      } as never)
    vi.mocked(retrieveCustomerOrThrow).mockResolvedValue({
      employee: { company_id: "comp_1" },
    } as never)
    vi.mocked(sdk.store.cart.create).mockResolvedValue({
      cart: { id: "cart_2" },
    } as never)
    request().mockResolvedValue({} as never)

    await expect(add()).resolves.toEqual({})
    expect(sdk.store.cart.create).toHaveBeenCalledWith(
      { region_id: "reg_1", metadata: { company_id: "comp_1" } },
      { fields: "id" },
      {}
    )
    expect(setCartId).toHaveBeenCalledWith("cart_2")
  })
})

describe("retrieveCart", () => {
  it("shows no cart when the read fails", async () => {
    vi.mocked(sdk.client.fetch).mockRejectedValue(busy())

    await expect(retrieveCart()).resolves.toBeNull()
  })
})

// The checkout page tells a missing cart from a failed read (#279).
describe("retrieveCartOrThrow", () => {
  it("throws a failed read, because the cart may still exist", async () => {
    vi.mocked(sdk.client.fetch).mockRejectedValue(busy())

    await expect(retrieveCartOrThrow()).rejects.toThrowError(
      "The server is busy"
    )
  })

  it("returns no cart when the API does not find it", async () => {
    vi.mocked(sdk.client.fetch).mockRejectedValue(
      new FetchError("Cart not found", "Not Found", 404)
    )

    await expect(retrieveCartOrThrow()).resolves.toBeNull()
  })

  it("returns no cart without reading when the shopper has none", async () => {
    vi.mocked(getCartId).mockResolvedValueOnce(undefined)

    await expect(retrieveCartOrThrow()).resolves.toBeNull()
    expect(sdk.client.fetch).not.toHaveBeenCalled()
  })

  it("reads the cart of the checkout link before the cookie", async () => {
    vi.mocked(sdk.client.fetch).mockResolvedValue({
      cart: { id: "cart_2" },
    } as never)

    await expect(retrieveCartOrThrow("cart_2")).resolves.toEqual({
      id: "cart_2",
    })
    expect(sdk.client.fetch).toHaveBeenCalledWith(
      "/store/carts/cart_2",
      expect.objectContaining({
        // The delivery step shows the method of the cart by name when the
        // shipping options cannot be read.
        query: {
          fields: expect.stringContaining("+shipping_methods.name"),
        },
      })
    )
  })
})

describe("setShippingAddress", () => {
  const addressForm = () => {
    const form = new FormData()
    form.set("shipping_address.first_name", "Ada")
    form.set("shipping_address.country_code", "dk")
    return form
  }

  it("keeps the e-mail address of the cart when the customer read fails", async () => {
    // retrieveCustomer returns null for a failed read.
    vi.mocked(retrieveCustomer).mockResolvedValue(null)
    vi.mocked(sdk.store.cart.update).mockResolvedValue({} as never)

    await expect(setShippingAddress(addressForm())).resolves.toEqual({})

    const body = vi.mocked(sdk.store.cart.update).mock.calls[0][1]
    expect(body).not.toHaveProperty("email")
    expect(body.shipping_address).toMatchObject({ first_name: "Ada" })
  })

  it("sets the e-mail address of the customer", async () => {
    vi.mocked(retrieveCustomer).mockResolvedValue({
      email: "ada@company-a.test",
    } as never)
    vi.mocked(sdk.store.cart.update).mockResolvedValue({} as never)

    await setShippingAddress(addressForm())

    expect(vi.mocked(sdk.store.cart.update).mock.calls[0][1]).toMatchObject({
      email: "ada@company-a.test",
    })
  })
})
