import {
  placeOrder,
  saveBillingAddress,
  setShippingAddress,
  setShippingMethod,
} from "@/lib/data/cart"
import { BUSY_MESSAGE, GENERIC_MESSAGE } from "@/lib/util/checkout-error"
import BillingAddress from "@/modules/checkout/components/billing-address"
import BillingAddressForm from "@/modules/checkout/components/billing-address-form"
import ContactDetailsForm from "@/modules/checkout/components/contact-details-form"
import Payment from "@/modules/checkout/components/payment"
import PaymentButton from "@/modules/checkout/components/payment-button"
import Shipping from "@/modules/checkout/components/shipping"
import ShippingAddress from "@/modules/checkout/components/shipping-address"
import ShippingAddressForm from "@/modules/checkout/components/shipping-address-form"
import { B2BCart } from "@/types"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({
  step: "delivery",
  push: (() => {}) as (url: string) => void,
}))

vi.mock("next/navigation", () => ({
  usePathname: () => "/dk/checkout",
  useRouter: () => ({ push: (url: string) => navigation.push(url) }),
  useSearchParams: () => new URLSearchParams({ step: navigation.step }),
  useParams: () => ({ countryCode: "dk" }),
}))
vi.mock("@/lib/data/cart", () => ({
  createCartApproval: vi.fn(),
  initiatePaymentSession: vi.fn(),
  placeOrder: vi.fn(),
  saveBillingAddress: vi.fn(),
  setBillingAddress: vi.fn(),
  setShippingAddress: vi.fn(),
  setShippingMethod: vi.fn(),
}))
vi.mock("@stripe/react-stripe-js", () => ({ CardElement: () => null }))
vi.mock(
  "@/modules/checkout/components/payment-button/adyen-payment-button",
  () => ({
    default: () => null,
  })
)

const address = (first_name: string) => ({
  first_name,
  last_name: "Buyer",
  address_1: "1 Main St",
  company: "Company A",
  postal_code: "1000",
  city: "Copenhagen",
  country_code: "dk",
  province: "",
  phone: "12345678",
})

const region = { countries: [{ iso_2: "dk" }] }

const cartWith = (fields: Partial<B2BCart>) =>
  ({ id: "cart_1", region, ...fields } as unknown as B2BCart)

const value = (testId: string) =>
  (screen.getByTestId(testId) as HTMLInputElement).value

const named = (name: string) =>
  (document.querySelector(`[name="${name}"]`) as HTMLInputElement).value

describe("checkout address forms", () => {
  it("fills the billing address from the cart and from each new address", () => {
    const { rerender } = render(
      <BillingAddressForm
        cart={cartWith({ billing_address: address("Ada") } as B2BCart)}
      />
    )
    expect(value("billing-first-name-input")).toBe("Ada")

    rerender(
      <BillingAddressForm
        cart={cartWith({ billing_address: address("Grace") } as B2BCart)}
      />
    )
    expect(value("billing-first-name-input")).toBe("Grace")
  })

  it("keeps the buyer's billing edits while the address does not change", () => {
    const billing_address = address("Ada")
    const { rerender } = render(
      <BillingAddressForm cart={cartWith({ billing_address } as B2BCart)} />
    )
    fireEvent.change(screen.getByTestId("billing-first-name-input"), {
      target: { value: "Edited" },
    })

    rerender(
      <BillingAddressForm cart={cartWith({ billing_address } as B2BCart)} />
    )
    expect(value("billing-first-name-input")).toBe("Edited")
  })

  it("fills the shipping address from the cart and from each new cart", () => {
    const { rerender } = render(
      <ShippingAddressForm
        customer={null}
        cart={cartWith({ shipping_address: address("Ada") } as B2BCart)}
      />
    )
    expect(value("shipping-first-name-input")).toBe("Ada")

    rerender(
      <ShippingAddressForm
        customer={null}
        cart={cartWith({ shipping_address: address("Grace") } as B2BCart)}
      />
    )
    expect(value("shipping-first-name-input")).toBe("Grace")
  })

  it("fills the contact details from each cart with an e-mail address", () => {
    const { rerender } = render(
      <ContactDetailsForm
        customer={null}
        cart={cartWith({
          email: "ada@company-a.test",
          metadata: { cost_center: "CC-1" },
        } as unknown as B2BCart)}
      />
    )
    expect(named("email")).toBe("ada@company-a.test")
    expect(named("cost_center")).toBe("CC-1")

    rerender(
      <ContactDetailsForm
        customer={null}
        cart={cartWith({
          email: "grace@company-a.test",
          metadata: { cost_center: "CC-2" },
        } as unknown as B2BCart)}
      />
    )
    expect(named("email")).toBe("grace@company-a.test")
    expect(named("cost_center")).toBe("CC-2")
  })

  it("fills the e-mail address of the customer for a cart without one", () => {
    // The cart has no e-mail address when the customer read failed while the
    // shipping address was saved (#279).
    render(
      <ContactDetailsForm
        customer={{ email: "ada@company-a.test" } as never}
        cart={cartWith({ email: "" } as unknown as B2BCart)}
      />
    )
    expect(named("email")).toBe("ada@company-a.test")
  })
})

describe("checkout step errors", () => {
  beforeEach(() => {
    navigation.step = "delivery"
    navigation.push = () => {}
  })

  it("clears the delivery error when the step closes and opens again", async () => {
    vi.mocked(setShippingMethod).mockRejectedValue(new Error("No delivery"))
    const cart = cartWith({ shipping_methods: [] } as unknown as B2BCart)
    const methods = [{ id: "so_1", name: "Standard", amount: 10 }] as never
    const step = () => (
      <Shipping cart={cart} availableShippingMethods={methods} />
    )
    const { rerender } = render(step())

    fireEvent.click(screen.getByText("Standard"))
    await waitFor(() =>
      expect(screen.getByTestId("delivery-option-error-message")).toBeTruthy()
    )

    navigation.step = "review"
    rerender(step())
    navigation.step = "delivery"
    rerender(step())

    expect(screen.queryByTestId("delivery-option-error-message")).toBeNull()
  })

  it("clears the payment error when the step closes and opens again", async () => {
    navigation.step = "payment"
    navigation.push = () => {
      throw new Error("Payment failed")
    }
    const cart = {
      shipping_methods: [{ id: "sm_1" }],
      payment_collection: {
        payment_sessions: [
          { provider_id: "pp_system_default", status: "pending" },
        ],
      },
    }
    const step = () => (
      <Payment
        cart={cart}
        availablePaymentMethods={[{ id: "pp_system_default" }]}
      />
    )
    const { rerender } = render(step())

    fireEvent.click(screen.getByTestId("submit-payment-button"))
    await waitFor(() =>
      expect(screen.getByTestId("payment-method-error-message")).toBeTruthy()
    )

    navigation.step = "review"
    rerender(step())
    navigation.step = "payment"
    rerender(step())

    expect(screen.queryByTestId("payment-method-error-message")).toBeNull()
  })
})

// A production build hides the message of an error that a server action
// throws and shows React's placeholder instead (#278).
const hiddenServerActionError = () =>
  new Error(
    "Minified React error #441; visit https://react.dev/errors/441 for the full message"
  )

describe("checkout API failures", () => {
  const methods = [
    { id: "so_1", name: "Standard", amount: 10 },
    { id: "so_2", name: "Express", amount: 20 },
  ] as never

  beforeEach(() => {
    navigation.step = "delivery"
    navigation.push = () => {}
  })

  it("removes the delivery error when a retry sets the method", async () => {
    vi.mocked(setShippingMethod).mockResolvedValueOnce({ error: BUSY_MESSAGE })
    vi.mocked(setShippingMethod).mockResolvedValueOnce({})
    const cart = cartWith({ shipping_methods: [] } as unknown as B2BCart)
    render(<Shipping cart={cart} availableShippingMethods={methods} />)

    fireEvent.click(screen.getByText("Standard"))
    await waitFor(() =>
      expect(
        screen.getByTestId("delivery-option-error-message").textContent
      ).toBe(BUSY_MESSAGE)
    )

    fireEvent.click(screen.getByText("Express"))
    await waitFor(() =>
      expect(screen.queryByTestId("delivery-option-error-message")).toBeNull()
    )
    expect(setShippingMethod).toHaveBeenLastCalledWith({
      cartId: "cart_1",
      shippingMethodId: "so_2",
    })
  })

  it("does not show the placeholder of a delivery action that threw", async () => {
    vi.mocked(setShippingMethod).mockRejectedValue(hiddenServerActionError())
    const cart = cartWith({ shipping_methods: [] } as unknown as B2BCart)
    render(<Shipping cart={cart} availableShippingMethods={methods} />)

    fireEvent.click(screen.getByText("Standard"))

    await waitFor(() =>
      expect(
        screen.getByTestId("delivery-option-error-message").textContent
      ).toBe(GENERIC_MESSAGE)
    )
  })

  it("stays on the shipping address step when the address is refused", async () => {
    navigation.step = "shipping-address"
    const pushed: string[] = []
    navigation.push = (url) => pushed.push(url)
    vi.mocked(setShippingAddress).mockResolvedValue({ error: BUSY_MESSAGE })
    const cart = cartWith({ shipping_address: address("Ada") } as B2BCart)
    render(<ShippingAddress cart={cart} customer={null} />)

    fireEvent.click(screen.getByTestId("submit-address-button"))

    await waitFor(() =>
      expect(screen.getByTestId("address-error-message").textContent).toBe(
        BUSY_MESSAGE
      )
    )
    expect(pushed).toEqual([])
  })

  it("keeps the billing form open when the shipping address is refused for billing", async () => {
    navigation.step = "billing-address"
    const pushed: string[] = []
    navigation.push = (url) => pushed.push(url)
    vi.mocked(saveBillingAddress).mockResolvedValue({ error: BUSY_MESSAGE })
    const cart = cartWith({ shipping_address: address("Ada") } as B2BCart)
    render(<BillingAddress cart={cart} />)

    const sameAsShipping = screen.getByRole("checkbox")
    fireEvent.click(sameAsShipping)

    await waitFor(() =>
      expect(screen.getByTestId("address-error-message").textContent).toBe(
        BUSY_MESSAGE
      )
    )
    expect(sameAsShipping.getAttribute("aria-checked")).toBe("false")
    expect(pushed).toEqual([])
  })

  it("shows why the order was not placed and removes it on a retry", async () => {
    navigation.step = "review"
    let finishRetry = (_result: { error?: string }) => {}
    vi.mocked(placeOrder).mockResolvedValueOnce({ error: BUSY_MESSAGE })
    vi.mocked(placeOrder).mockReturnValueOnce(
      new Promise((resolve) => {
        finishRetry = resolve
      })
    )
    const cart = cartWith({
      email: "ada@company-a.test",
      shipping_address: address("Ada"),
      billing_address: address("Ada"),
      shipping_methods: [{ id: "sm_1" }],
      payment_collection: {
        payment_sessions: [
          { provider_id: "pp_system_default", status: "pending" },
        ],
      },
    } as unknown as B2BCart)
    render(<PaymentButton cart={cart} data-testid="submit-order-button" />)

    fireEvent.click(screen.getByTestId("submit-order-button"))
    await waitFor(() =>
      expect(
        screen.getByTestId("manual-payment-error-message").textContent
      ).toBe(BUSY_MESSAGE)
    )

    fireEvent.click(screen.getByTestId("submit-order-button"))
    await waitFor(() =>
      expect(screen.queryByTestId("manual-payment-error-message")).toBeNull()
    )
    finishRetry({})
    expect(placeOrder).toHaveBeenCalledTimes(2)
  })
})
