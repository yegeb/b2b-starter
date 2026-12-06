import RetryButton from "@/modules/checkout/components/retry-button"
import Button from "@/modules/common/components/button"
import LocalizedClientLink from "@/modules/common/components/localized-client-link"
import { Container, Heading, Text } from "@medusajs/ui"

/**
 * Shown in place of the checkout when its cart or customer could not be read,
 * for example when the API is busy. The cart may still exist, so this is not
 * "Page not found" (#279).
 */
const CheckoutUnavailable = ({ error }: { error: string }) => (
  <div className="content-container flex justify-center py-24">
    <Container
      className="flex w-full max-w-md flex-col items-center gap-y-4 p-8 text-center"
      data-testid="checkout-unavailable"
    >
      <Heading level="h2" className="text-xl">
        We could not load the checkout
      </Heading>
      <Text className="text-ui-fg-subtle" role="alert">
        {error}
      </Text>
      <div className="flex flex-wrap justify-center gap-2">
        <RetryButton data-testid="checkout-retry-button" />
        <LocalizedClientLink href="/cart">
          <Button variant="secondary">Back to shopping cart</Button>
        </LocalizedClientLink>
      </div>
    </Container>
  </div>
)

export default CheckoutUnavailable
