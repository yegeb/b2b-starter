import { retrieveCart } from "@/lib/data/cart"
import { retrieveCustomer } from "@/lib/data/customer"
import { getCheckoutStep, isCheckoutStep } from "@/lib/util/get-checkout-step"
import Wrapper from "@/modules/checkout/components/payment-wrapper"
import CheckoutForm from "@/modules/checkout/templates/checkout-form"
import CheckoutSummary from "@/modules/checkout/templates/checkout-summary"
import { B2BCart } from "@/types/global"
import { Metadata } from "next"
import { notFound, redirect } from "next/navigation"

export const metadata: Metadata = {
  title: "Checkout",
}

type SearchParams = { [key: string]: string | string[] | undefined }

/**
 * Keeps the query of the request and sets the step to open.
 */
function checkoutPath(
  countryCode: string,
  searchParams: SearchParams,
  step: string
) {
  const query = new URLSearchParams()

  for (const [key, value] of Object.entries(searchParams)) {
    for (const item of [value ?? []].flat()) {
      query.append(key, item)
    }
  }
  query.set("step", step)

  return `/${countryCode}/checkout?${query}`
}

export default async function Checkout(props: {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<SearchParams>
}) {
  const { countryCode } = await props.params
  const searchParams = await props.searchParams
  const cartId = searchParams.cartId as string
  const cart = (await retrieveCart(cartId)) as B2BCart

  if (!cart) {
    return notFound()
  }

  const customer = await retrieveCustomer()

  // Each step opens only when the URL names it. Open the first step that the
  // cart has not completed when the URL names no step or an unknown step.
  if (!isCheckoutStep(searchParams.step)) {
    redirect(
      checkoutPath(countryCode, searchParams, getCheckoutStep(cart, customer))
    )
  }

  return (
    <Wrapper cart={cart}>
      <div className="grid grid-cols-1 small:grid-cols-[1fr_416px] content-container gap-2 py-24 h-full">
        <CheckoutForm cart={cart} customer={customer} />
        <div className="relative">
          <CheckoutSummary cart={cart} />
        </div>
      </div>
    </Wrapper>
  )
}
