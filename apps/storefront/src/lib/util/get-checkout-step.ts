import { ApprovalStatusType, B2BCart, B2BCustomer } from "@/types"

export const CHECKOUT_STEPS = [
  "shipping-address",
  "billing-address",
  "delivery",
  "contact-details",
  "payment",
  "review",
] as const

export type CheckoutStep = (typeof CHECKOUT_STEPS)[number]

export function isCheckoutStep(step: unknown): step is CheckoutStep {
  return CHECKOUT_STEPS.includes(step as CheckoutStep)
}

/**
 * Tells if the checkout shows the payment step. A cart that needs approval
 * shows it only to a company admin after the approval.
 */
export function showsPaymentStep(
  cart: B2BCart,
  customer: B2BCustomer | null | undefined
) {
  const requiresApproval =
    cart.company?.approval_settings?.requires_admin_approval ||
    cart.company?.approval_settings?.requires_sales_manager_approval

  return (
    !requiresApproval ||
    (!!customer?.employee?.is_admin &&
      cart.approval_status?.status === ApprovalStatusType.APPROVED)
  )
}

/**
 * Returns the first checkout step that the cart has not completed. A complete
 * cart, or a cart that waits for approval, goes to the review step.
 */
export function getCheckoutStep(
  cart: B2BCart,
  customer?: B2BCustomer | null
): CheckoutStep {
  if (!cart.shipping_address?.address_1) {
    return "shipping-address"
  }

  if (!cart.billing_address?.address_1) {
    return "billing-address"
  }

  if (!cart.shipping_methods?.length) {
    return "delivery"
  }

  if (!cart.email) {
    return "contact-details"
  }

  const hasPendingPaymentSession =
    cart.payment_collection?.payment_sessions?.some(
      (session) => session.status === "pending"
    )

  if (showsPaymentStep(cart, customer) && !hasPendingPaymentSession) {
    return "payment"
  }

  return "review"
}
