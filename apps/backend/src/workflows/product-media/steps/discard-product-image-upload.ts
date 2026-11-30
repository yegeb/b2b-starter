import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  PRODUCT_MEDIA_MODULE,
  ProductMediaModuleService,
} from "../../../modules/product-media";

export const discardProductImageUploadStepId =
  "discard-product-image-upload-step";

/** Delete a reserved upload that stored no original. A stored upload stays. */
export const discardProductImageUploadStep = createStep(
  discardProductImageUploadStepId,
  async (input: { id: string }, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const discarded = await productMedia.discardProductImageUpload(input.id);
    return new StepResponse({ id: input.id, discarded });
  }
);
