import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { discardProductImageUploadStep } from "../steps/discard-product-image-upload";

/**
 * Delete a reserved upload whose original was not stored (CMPE 48A task
 * I1), for example after a rejected or interrupted stream.
 */
export const discardProductImageUploadWorkflow = createWorkflow(
  "discard-product-image-upload",
  function (input: { id: string }) {
    const result = discardProductImageUploadStep(input);
    return new WorkflowResponse(result);
  }
);
