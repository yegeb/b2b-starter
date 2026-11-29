import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework";
import { MedusaError, OrderWorkflowEvents } from "@medusajs/framework/utils";
import { PublicationKind } from "../modules/publication";
import { reconcilePublicationIntentWorkflow } from "../workflows/publication/workflows/reconcile-publication-intent";

/** Matches the cart lock wait of the core complete-cart workflow. */
const CART_LOCK_TIMEOUT_SECONDS = 30;

/**
 * Stage the `order.placed` publication intent when the event arrives (CMPE 48A
 * task E2). The core complete-cart workflow releases the event after it
 * commits, so this is the fast path. The worker reconciliation pass stages the
 * same intent when this subscriber fails or never runs.
 */
export default async function stageOrderPlacedIntent({
  event,
  container,
}: SubscriberArgs<{ id: string }>) {
  const { result } = await reconcilePublicationIntentWorkflow(container).run({
    input: {
      source: PublicationKind.ORDER_PLACED,
      subject_id: event.data.id,
      lock_timeout_seconds: CART_LOCK_TIMEOUT_SECONDS,
    },
  });
  if (result.outcome === "in_flight") {
    // Let the event bus retry. The reconciliation pass covers the last failure.
    throw new MedusaError(
      MedusaError.Types.CONFLICT,
      `The cart of order ${event.data.id} is still locked`
    );
  }
}

export const config: SubscriberConfig = {
  event: OrderWorkflowEvents.PLACED,
  context: { subscriberId: "stage-order-placed-intent" },
};
