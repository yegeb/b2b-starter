import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  acquireLockStep,
  releaseLockStep,
  useQueryGraphStep,
} from "@medusajs/medusa/core-flows";
import {
  productMediaLockKey,
  type ReserveProductImageUploadInput,
} from "../../../modules/product-media";
import { reserveProductImageUploadStep } from "../steps/reserve-product-image-upload";

/**
 * The longest wait for the media lock of the product, in seconds. The worker
 * holds the lock while it decides on and publishes one upload (I4).
 */
export const RESERVE_PRODUCT_IMAGE_UPLOAD_LOCK_TIMEOUT_SECONDS = 30;

/** The expiry of the lock, so a stopped API process cannot keep it. */
export const RESERVE_PRODUCT_IMAGE_UPLOAD_LOCK_TTL_SECONDS = 60;

/**
 * Reserve a merchant image upload on an existing product (CMPE 48A task I1).
 * The product must exist. The result is an `uploading` row with the next
 * media version of the product and the object key of the original.
 *
 * The workflow holds the media lock of the product with the Locking Module,
 * the lock that the worker holds while it decides on and publishes an upload
 * of the product (I4). A new upload therefore exists either before the
 * worker decides, and the worker sees it, or after the publication ends.
 */
export const reserveProductImageUploadWorkflow = createWorkflow(
  "reserve-product-image-upload",
  function (input: ReserveProductImageUploadInput) {
    useQueryGraphStep({
      entity: "product",
      fields: ["id"],
      filters: { id: input.product_id },
      options: { throwIfKeyNotFound: true },
    });
    const key = transform({ input }, ({ input }) =>
      productMediaLockKey(input.product_id)
    );
    acquireLockStep({
      key,
      timeout: RESERVE_PRODUCT_IMAGE_UPLOAD_LOCK_TIMEOUT_SECONDS,
      ttl: RESERVE_PRODUCT_IMAGE_UPLOAD_LOCK_TTL_SECONDS,
    });
    const upload = reserveProductImageUploadStep(input);
    releaseLockStep({ key });
    return new WorkflowResponse(upload);
  }
);
