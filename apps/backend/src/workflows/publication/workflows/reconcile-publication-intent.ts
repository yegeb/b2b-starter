import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  ReconcilePublicationIntentInput,
  reconcilePublicationIntentStep,
} from "../steps/reconcile-publication-intent";

export const reconcilePublicationIntentWorkflowId =
  "reconcile-publication-intent";

/**
 * Stage the publication intent of one approval or order from its committed
 * records. The order.placed subscriber and the worker reconciliation pass both
 * run it, and a repeated run stages nothing new.
 */
export const reconcilePublicationIntentWorkflow = createWorkflow(
  reconcilePublicationIntentWorkflowId,
  (input: ReconcilePublicationIntentInput) =>
    new WorkflowResponse(reconcilePublicationIntentStep(input))
);
