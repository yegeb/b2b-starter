import Checkout from "@/app/[countryCode]/(checkout)/checkout/page"
import { retrieveCartOrThrow } from "@/lib/data/cart"
import { retrieveCustomerOrThrow } from "@/lib/data/customer"
import { BUSY_MESSAGE } from "@/lib/util/checkout-error"
import { B2BCart, B2BCustomer } from "@/types"
import { FetchError } from "@medusajs/js-sdk"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { notFound } from "next/navigation"
import { beforeEach, describe, expect, it, vi } from "vitest"

const router = vi.hoisted(() => ({ refresh: (() => {}) as () => void }))

vi.mock("next/navigation", () => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND")
  }),
  redirect: vi.fn(),
  unstable_rethrow: vi.fn(),
  useRouter: () => ({ refresh: () => router.refresh() }),
  useParams: () => ({ countryCode: "dk" }),
}))
vi.mock("@/lib/data/cart", () => ({ retrieveCartOrThrow: vi.fn() }))
vi.mock("@/lib/data/customer", () => ({ retrieveCustomerOrThrow: vi.fn() }))
vi.mock("@/modules/checkout/templates/checkout-form", () => ({
  default: () => <div data-testid="checkout-form" />,
}))
vi.mock("@/modules/checkout/templates/checkout-summary", () => ({
  default: () => <div data-testid="checkout-summary" />,
}))
vi.mock("@/modules/checkout/components/payment-wrapper", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))

// The API answers 503 when its Store API gate is full (#275).
const busy = () =>
  new FetchError(
    "The server is busy. Try again in a moment.",
    "Service Unavailable",
    503
  )

const cart = { id: "cart_1" } as unknown as B2BCart
const customer = { email: "ada@company-a.test" } as unknown as B2BCustomer

const renderPage = async () =>
  render(
    await Checkout({
      params: Promise.resolve({ countryCode: "dk" }),
      searchParams: Promise.resolve({ step: "delivery" }),
    })
  )

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
  router.refresh = () => {}
})

// A failed Store API read keeps the checkout page (#279).
describe("checkout page reads", () => {
  it("shows the checkout when the cart and the customer are read", async () => {
    vi.mocked(retrieveCartOrThrow).mockResolvedValue(cart)
    vi.mocked(retrieveCustomerOrThrow).mockResolvedValue(customer)

    await renderPage()

    expect(screen.getByTestId("checkout-form")).toBeTruthy()
    expect(screen.getByTestId("checkout-summary")).toBeTruthy()
    expect(screen.queryByTestId("checkout-unavailable")).toBeNull()
  })

  it("asks the buyer to try again instead of 'Page not found' when the cart read fails", async () => {
    vi.mocked(retrieveCartOrThrow).mockRejectedValue(busy())
    const refresh = vi.fn()
    router.refresh = refresh

    await renderPage()

    const unavailable = screen.getByTestId("checkout-unavailable")
    expect(within(unavailable).getByText(BUSY_MESSAGE)).toBeTruthy()
    expect(notFound).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId("checkout-retry-button"))
    expect(refresh).toHaveBeenCalledOnce()
  })

  it("shows 'Page not found' for a cart that does not exist", async () => {
    vi.mocked(retrieveCartOrThrow).mockResolvedValue(null)

    await expect(renderPage()).rejects.toThrowError("NEXT_NOT_FOUND")
    expect(retrieveCustomerOrThrow).not.toHaveBeenCalled()
  })

  it("asks the buyer to try again when the customer read fails", async () => {
    vi.mocked(retrieveCartOrThrow).mockResolvedValue(cart)
    vi.mocked(retrieveCustomerOrThrow).mockRejectedValue(busy())

    await renderPage()

    expect(screen.getByTestId("checkout-unavailable")).toBeTruthy()
    expect(screen.queryByTestId("checkout-form")).toBeNull()
  })
})
