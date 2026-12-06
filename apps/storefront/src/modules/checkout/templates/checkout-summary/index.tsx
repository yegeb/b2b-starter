import ItemsPreviewTemplate from "@/modules/cart/templates/preview"
import CheckoutTotals from "@/modules/checkout/components/checkout-totals"
import PromotionCode from "@/modules/checkout/components/promotion-code"
import Review from "@/modules/checkout/components/review"
import Divider from "@/modules/common/components/divider"
import { B2BCart, B2BCustomer } from "@/types"
import { Container } from "@medusajs/ui"

const CheckoutSummary = ({
  cart,
  customer,
}: {
  cart: B2BCart
  customer: B2BCustomer | null
}) => {
  return (
    <Container className="sticky top-2 h-fit w-full flex flex-col small:mt-10">
      <ItemsPreviewTemplate
        items={cart?.items}
        currencyCode={cart.currency_code}
      />
      <Divider className="my-2" />
      <CheckoutTotals cartOrOrder={cart} />
      <PromotionCode cart={cart} />
      <Divider className="my-2" />
      <Review cart={cart} customer={customer} />
    </Container>
  )
}

export default CheckoutSummary
