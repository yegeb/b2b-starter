import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type {
  MarkProductImageUploadProcessingFailedInput,
  MarkProductImageUploadSupersededInput,
} from "../../../modules/product-media";
import {
  markProductImageUploadProcessingFailedStep,
  markProductImageUploadSupersededStep,
} from "../steps/end-processed-product-image-upload";

/**
 * Record that a `pending` upload gets no catalog image (CMPE 48A task I4):
 * the image function rejected the original, the result is not valid, or no
 * result came before the deadline. The product stays unchanged.
 */
export const failProductImageUploadProcessingWorkflow = createWorkflow(
  "fail-product-image-upload-processing",
  function (input: MarkProductImageUploadProcessingFailedInput) {
    const upload = markProductImageUploadProcessingFailedStep(input);
    return new WorkflowResponse(upload);
  }
);

/**
 * Record that a newer upload of the product replaced a `pending` upload
 * (CMPE 48A task I4). The upload never publishes, and the product stays
 * unchanged.
 */
export const supersedeProductImageUploadWorkflow = createWorkflow(
  "supersede-product-image-upload",
  function (input: MarkProductImageUploadSupersededInput) {
    const upload = markProductImageUploadSupersededStep(input);
    return new WorkflowResponse(upload);
  }
);
