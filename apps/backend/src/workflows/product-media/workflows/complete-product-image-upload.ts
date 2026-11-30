import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type { MarkProductImageUploadStoredInput } from "../../../modules/product-media";
import { markProductImageUploadStoredStep } from "../steps/mark-product-image-upload-stored";

/**
 * Record the stored original of a reserved upload (CMPE 48A task I1). The
 * upload becomes `pending` with the object generation and the size.
 */
export const completeProductImageUploadWorkflow = createWorkflow(
  "complete-product-image-upload",
  function (input: MarkProductImageUploadStoredInput) {
    const upload = markProductImageUploadStoredStep(input);
    return new WorkflowResponse(upload);
  }
);
