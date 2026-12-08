import { completeCartWorkflow } from "@medusajs/core-flows";
import { StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";
import { getCartApprovalStatus } from "../../utils/get-cart-approval-status";
import { checkSpendingLimit } from "../../utils/check-spending-limit";

/**
 * Refuse to complete a cart that waits for approval or whose total exceeds the
 * employee's spending limit.
 *
 * The cart total is a computed field: Query reads the items, tax lines,
 * adjustments, shipping methods and credit lines of the cart to compute it.
 * Most employees have no spending limit, so the hook reads the total only
 * when the customer's employee has one (#313).
 */
completeCartWorkflow.hooks.validate(async ({ cart }, { container }) => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);

  const {
    data: [queryCart],
  } = await query.graph({
    entity: "cart",
    fields: ["approvals.status", "customer_id"],
    filters: {
      id: cart.id,
    },
  });

  // Check if cart is pending approval
  const { isPendingApproval } = getCartApprovalStatus(queryCart);

  if (isPendingApproval) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Cart is pending approval"
    );
  }

  // Check if spending limit will be exceeded
  if (queryCart.customer_id) {
    const {
      data: [customer],
    } = await query.graph({
      entity: "customer",
      fields: ["employee.spending_limit"],
      filters: {
        id: queryCart.customer_id,
      },
    });

    if (customer.employee?.spending_limit) {
      const {
        data: [cartTotal],
      } = await query.graph({
        entity: "cart",
        fields: ["total"],
        filters: {
          id: cart.id,
        },
      });

      const spendLimitExceeded = checkSpendingLimit(
        cartTotal as any,
        customer as any
      );

      if (spendLimitExceeded) {
        throw new MedusaError(
          MedusaError.Types.NOT_ALLOWED,
          "Cart total exceeds spending limit"
        );
      }
    }
  }

  return new StepResponse(undefined, null);
});
