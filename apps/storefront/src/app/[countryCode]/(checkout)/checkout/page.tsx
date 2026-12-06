import { retrieveCartOrThrow } from "@/lib/data/cart"
import { retrieveCustomerOrThrow } from "@/lib/data/customer"
import { readForCheckout } from "@/lib/util/checkout-read"
import Wrapper from "@/modules/checkout/components/payment-wrapper"
import CheckoutForm from "@/modules/checkout/templates/checkout-form"
import CheckoutSummary from "@/modules/checkout/templates/checkout-summary"
import CheckoutUnavailable from "@/modules/checkout/templates/checkout-unavailable"
import { B2BCart } from "@/types/global"
import { Metadata } from "next"
import { notFound } from "next/navigation"

export const metadata: Metadata = {
  title: "Checkout",
}

export default async function Checkout(props: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const searchParams = await props.searchParams
  const cartId = searchParams.cartId as string

  const cartRead = await readForCheckout("retrieveCart", () =>
    retrieveCartOrThrow(cartId)
  )

  if (!cartRead.ok) {
    return <CheckoutUnavailable error={cartRead.error} />
  }

  const cart = cartRead.data as B2BCart | null

  if (!cart) {
    return notFound()
  }

  const customerRead = await readForCheckout(
    "retrieveCustomer",
    retrieveCustomerOrThrow
  )

  if (!customerRead.ok) {
    return <CheckoutUnavailable error={customerRead.error} />
  }

  const customer = customerRead.data

  return (
    <Wrapper cart={cart}>
      <div className="grid grid-cols-1 small:grid-cols-[1fr_416px] content-container gap-2 py-24 h-full">
        <CheckoutForm cart={cart} customer={customer} />
        <div className="relative">
          <CheckoutSummary cart={cart} customer={customer} />
        </div>
      </div>
    </Wrapper>
  )
}
