import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import type { MarkProductImageUploadFailedInput } from "../../../modules/product-media";
import { markProductImageUploadFailedStep } from "../steps/mark-product-image-upload-failed";

/**
 * Keep a reserved upload whose write or completion failed in a way that can
 * leave the original (CMPE 48A task I1). The row stays `uploading` with
 * `failed_at` and `failure`, and the worker settles it later.
 */
export const markProductImageUploadFailedWorkflow = createWorkflow(
  "mark-product-image-upload-failed",
  function (input: MarkProductImageUploadFailedInput) {
    const upload = markProductImageUploadFailedStep(input);
    return new WorkflowResponse(upload);
  }
);
