import { listCartShippingMethods } from "@/lib/data/fulfillment"
import { listCartPaymentMethods } from "@/lib/data/payment"
import { BUSY_MESSAGE } from "@/lib/util/checkout-error"
import CheckoutForm from "@/modules/checkout/templates/checkout-form"
import { B2BCart, B2BCustomer } from "@/types"
import { FetchError } from "@medusajs/js-sdk"
import { render, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({ step: "delivery" }))

vi.mock("next/navigation", () => ({
  unstable_rethrow: vi.fn(),
  usePathname: () => "/dk/checkout",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams({ step: navigation.step }),
  useParams: () => ({ countryCode: "dk" }),
}))
vi.mock("@/lib/data/cart", () => ({}))
vi.mock("@/lib/data/fulfillment", () => ({ listCartShippingMethods: vi.fn() }))
vi.mock("@/lib/data/payment", () => ({ listCartPaymentMethods: vi.fn() }))
vi.mock("@stripe/react-stripe-js", () => ({ CardElement: () => null }))

// The API answers 503 when its Store API gate is full (#275).
const busy = () =>
  new FetchError(
    "The server is busy. Try again in a moment.",
    "Service Unavailable",
    503
  )

const cart = {
  id: "cart_1",
  region: { id: "reg_1", countries: [{ iso_2: "dk" }] },
  currency_code: "eur",
  shipping_methods: [
    { shipping_option_id: "so_1", name: "Express", amount: 15 },
  ],
} as unknown as B2BCart

const customer = {
  email: "ada@company-a.test",
  employee: { is_admin: true },
} as unknown as B2BCustomer

const renderForm = async () => render(await CheckoutForm({ cart, customer }))

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {})
})

// A failed read of a step keeps the rest of the form (#279).
describe("checkout form reads", () => {
  it("keeps the form and shows the error in the delivery step", async () => {
    navigation.step = "delivery"
    vi.mocked(listCartShippingMethods).mockRejectedValue(busy())
    vi.mocked(listCartPaymentMethods).mockResolvedValue([])

    await renderForm()

    expect(screen.getByText("Shipping Address")).toBeTruthy()
    expect(screen.getByText("Payment Method")).toBeTruthy()
    const readError = screen.getByTestId("delivery-options-read-error")
    expect(within(readError).getByText(BUSY_MESSAGE)).toBeTruthy()
    expect(within(readError).getByText("Try again")).toBeTruthy()
  })

  it("shows the delivery method of the cart when the options cannot be read", async () => {
    navigation.step = "payment"
    vi.mocked(listCartShippingMethods).mockRejectedValue(busy())
    vi.mocked(listCartPaymentMethods).mockResolvedValue([])

    await renderForm()

    expect(screen.getByText(/Express/)).toBeTruthy()
    expect(screen.queryByTestId("delivery-options-read-error")).toBeNull()
  })

  it("keeps the form and shows the error in the payment step", async () => {
    navigation.step = "payment"
    vi.mocked(listCartShippingMethods).mockResolvedValue([])
    vi.mocked(listCartPaymentMethods).mockRejectedValue(busy())

    await renderForm()

    expect(screen.getByText("Delivery Method")).toBeTruthy()
    const readError = screen.getByTestId("payment-methods-read-error")
    expect(within(readError).getByText(BUSY_MESSAGE)).toBeTruthy()
  })
})
