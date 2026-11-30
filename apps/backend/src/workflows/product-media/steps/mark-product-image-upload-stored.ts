import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  MarkProductImageUploadStoredInput,
  PRODUCT_MEDIA_MODULE,
  ProductImageUploadRecord,
  ProductMediaModuleService,
} from "../../../modules/product-media";

export const markProductImageUploadStoredStepId =
  "mark-product-image-upload-stored-step";

/**
 * Record the stored original of an `uploading` row and make it `pending`.
 * The step has no compensation: it is the last step of its workflow.
 */
export const markProductImageUploadStoredStep = createStep(
  markProductImageUploadStoredStepId,
  async (input: MarkProductImageUploadStoredInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.markProductImageUploadStored(input);
    return new StepResponse(upload);
  }
);
