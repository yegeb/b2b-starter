import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  PRODUCT_MEDIA_MODULE,
  ProductImageUploadRecord,
  ProductMediaModuleService,
  ReserveProductImageUploadInput,
} from "../../../modules/product-media";

export const reserveProductImageUploadStepId =
  "reserve-product-image-upload-step";

/**
 * Reserve one `uploading` row with the next media version of the product.
 * Compensation deletes the row while it is still `uploading`.
 */
export const reserveProductImageUploadStep = createStep(
  reserveProductImageUploadStepId,
  async (input: ReserveProductImageUploadInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.reserveProductImageUpload(input);
    return new StepResponse(upload, upload.id);
  },
  async (id: string | undefined, { container }) => {
    if (!id) {
      return;
    }
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    await productMedia.discardProductImageUpload(id);
  }
);
