import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  MarkProductImageUploadFailedInput,
  PRODUCT_MEDIA_MODULE,
  ProductImageUploadRecord,
  ProductMediaModuleService,
} from "../../../modules/product-media";

export const markProductImageUploadFailedStepId =
  "mark-product-image-upload-failed-step";

/**
 * Record a failed write or completion of an `uploading` row whose original
 * can exist. The step has no compensation: it is the last step of its
 * workflow.
 */
export const markProductImageUploadFailedStep = createStep(
  markProductImageUploadFailedStepId,
  async (input: MarkProductImageUploadFailedInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.markProductImageUploadFailed(input);
    return new StepResponse(upload);
  }
);
