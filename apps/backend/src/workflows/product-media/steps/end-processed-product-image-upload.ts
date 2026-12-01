import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  MarkProductImageUploadProcessingFailedInput,
  MarkProductImageUploadPublishedInput,
  MarkProductImageUploadSupersededInput,
  PRODUCT_MEDIA_MODULE,
  ProductImageUploadRecord,
  ProductMediaModuleService,
} from "../../../modules/product-media";

/**
 * The steps that end a `pending` upload after the worker read its result
 * (CMPE 48A task I4). Each step changes only a `pending` row and throws for
 * a row in any other status.
 */

export const markProductImageUploadPublishedStepId =
  "mark-product-image-upload-published-step";

/**
 * Record that the derivatives of the upload are the product images. The
 * compensation returns the row to `pending`, so a later pass tries again.
 */
export const markProductImageUploadPublishedStep = createStep(
  markProductImageUploadPublishedStepId,
  async (input: MarkProductImageUploadPublishedInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.markProductImageUploadPublished(input);
    return new StepResponse(upload, upload.id);
  },
  async (id, { container }) => {
    if (!id) {
      return;
    }
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    await productMedia.restoreProductImageUploadPending(id);
  }
);

export const markProductImageUploadProcessingFailedStepId =
  "mark-product-image-upload-processing-failed-step";

/**
 * Record that the upload gets no catalog image. The step has no
 * compensation: it is the only step of its workflow.
 */
export const markProductImageUploadProcessingFailedStep = createStep(
  markProductImageUploadProcessingFailedStepId,
  async (input: MarkProductImageUploadProcessingFailedInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.markProductImageUploadProcessingFailed(input);
    return new StepResponse(upload);
  }
);

export const markProductImageUploadSupersededStepId =
  "mark-product-image-upload-superseded-step";

/**
 * Record that a newer upload replaced the upload. The step has no
 * compensation: it is the only step of its workflow.
 */
export const markProductImageUploadSupersededStep = createStep(
  markProductImageUploadSupersededStepId,
  async (input: MarkProductImageUploadSupersededInput, { container }) => {
    const productMedia =
      container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
    const upload: ProductImageUploadRecord =
      await productMedia.markProductImageUploadSuperseded(input);
    return new StepResponse(upload);
  }
);
