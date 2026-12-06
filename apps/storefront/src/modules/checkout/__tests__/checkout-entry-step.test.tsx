import Checkout from "@/app/[countryCode]/(checkout)/checkout/page"
import { retrieveCartOrThrow } from "@/lib/data/cart"
import { retrieveCustomerOrThrow } from "@/lib/data/customer"
import { getCheckoutStep, isCheckoutStep } from "@/lib/util/get-checkout-step"
import ShippingAddress from "@/modules/checkout/components/shipping-address"
import { ApprovalStatusType, B2BCart, B2BCustomer } from "@/types"
import { render, screen } from "@testing-library/react"
import { redirect } from "next/navigation"
import { beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({ step: "billing-address" }))

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  redirect: vi.fn(),
  usePathname: () => "/dk/checkout",
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams({ step: navigation.step }),
}))
vi.mock("@/lib/data/cart", () => ({
  retrieveCartOrThrow: vi.fn(),
  setShippingAddress: vi.fn(),
}))
vi.mock("@/lib/data/customer", () => ({ retrieveCustomerOrThrow: vi.fn() }))
vi.mock("@/modules/checkout/components/payment-wrapper", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("@/modules/checkout/templates/checkout-form", () => ({
  default: () => null,
}))
vi.mock("@/modules/checkout/templates/checkout-summary", () => ({
  default: () => null,
}))

const address = {
  first_name: "Ada",
  last_name: "Buyer",
  address_1: "1 Main St",
  postal_code: "1000",
  city: "Copenhagen",
  country_code: "dk",
}

const newCart = { id: "cart_1", email: "buyer@example.test" }
const addressed = {
  ...newCart,
  shipping_address: address,
  billing_address: address,
  shipping_methods: [],
}
const delivered = {
  ...addressed,
  shipping_methods: [{ id: "sm_1" }],
}
const paid = {
  ...delivered,
  payment_collection: { payment_sessions: [{ status: "pending" }] },
}
const needsApproval = {
  company: { approval_settings: { requires_admin_approval: true } },
}

const cartWith = (fields: object) => fields as unknown as B2BCart
const admin = { employee: { is_admin: true } } as unknown as B2BCustomer

describe("first checkout step", () => {
  it("is the first step that the cart has not completed", () => {
    expect(getCheckoutStep(cartWith(newCart))).toBe("shipping-address")
    expect(
      getCheckoutStep(cartWith({ ...newCart, shipping_address: address }))
    ).toBe("billing-address")
    expect(getCheckoutStep(cartWith(addressed))).toBe("delivery")
    expect(getCheckoutStep(cartWith({ ...delivered, email: null }))).toBe(
      "contact-details"
    )
    expect(getCheckoutStep(cartWith(delivered))).toBe("payment")
    expect(getCheckoutStep(cartWith(paid))).toBe("review")
  })

  it("is the review when the checkout does not show the payment step", () => {
    const cart = cartWith({ ...delivered, ...needsApproval })

    expect(getCheckoutStep(cart, null)).toBe("review")
    expect(getCheckoutStep(cart, admin)).toBe("review")
    expect(
      getCheckoutStep(
        cartWith({
          ...delivered,
          ...needsApproval,
          approval_status: { status: ApprovalStatusType.APPROVED },
        }),
        admin
      )
    ).toBe("payment")
  })

  it("is a step that a checkout component opens", () => {
    for (const cart of [newCart, addressed, delivered, paid]) {
      expect(isCheckoutStep(getCheckoutStep(cartWith(cart)))).toBe(true)
    }
    expect(isCheckoutStep("contact-information")).toBe(false)
    expect(isCheckoutStep(undefined)).toBe(false)
  })
})

describe("checkout page", () => {
  const open = (searchParams: Record<string, string | string[]>) =>
    Checkout({
      params: Promise.resolve({ countryCode: "dk" }),
      searchParams: Promise.resolve(searchParams),
    })

  beforeEach(() => {
    vi.mocked(retrieveCustomerOrThrow).mockResolvedValue(null)
  })

  it.each([
    [newCart, "shipping-address"],
    [addressed, "delivery"],
    [delivered, "payment"],
  ])(
    "opens the first incomplete step when the URL has no step",
    async (cart, step) => {
      vi.mocked(retrieveCartOrThrow).mockResolvedValue(cartWith(cart))

      await open({})

      expect(redirect).toHaveBeenCalledWith(`/dk/checkout?step=${step}`)
    }
  )

  it("replaces an unknown step and keeps the rest of the query", async () => {
    vi.mocked(retrieveCartOrThrow).mockResolvedValue(cartWith(newCart))

    await open({ cartId: "cart_1", step: "contact-information" })

    expect(redirect).toHaveBeenCalledWith(
      "/dk/checkout?cartId=cart_1&step=shipping-address"
    )
  })

  it("opens the step that the URL names", async () => {
    vi.mocked(retrieveCartOrThrow).mockResolvedValue(cartWith(newCart))

    await open({ step: "delivery" })

    expect(redirect).not.toHaveBeenCalled()
  })
})

describe("closed shipping address step", () => {
  it("shows no spinner and no check mark when the cart has no address", () => {
    const { container } = render(
      <ShippingAddress cart={cartWith(newCart)} customer={null} />
    )

    expect(container.querySelector(".animate-spin")).toBeNull()
    expect(container.querySelector("svg")).toBeNull()
    expect(screen.queryByTestId("edit-address-button")).toBeNull()
    expect(screen.queryByTestId("shipping-address-summary")).toBeNull()
  })

  it("shows the address and the edit button when the cart has an address", () => {
    render(<ShippingAddress cart={cartWith(addressed)} customer={null} />)

    expect(screen.getByTestId("shipping-address-summary").textContent).toBe(
      "Ada Buyer, 1 Main St, 1000, Copenhagen, DK"
    )
    expect(screen.getByTestId("edit-address-button")).toBeTruthy()
  })
})
