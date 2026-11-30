import {
  createWorkflow,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { useQueryGraphStep } from "@medusajs/medusa/core-flows";
import type { ReserveProductImageUploadInput } from "../../../modules/product-media";
import { reserveProductImageUploadStep } from "../steps/reserve-product-image-upload";

/**
 * Reserve a merchant image upload on an existing product (CMPE 48A task I1).
 * The product must exist. The result is an `uploading` row with the next
 * media version of the product and the object key of the original.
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
    const upload = reserveProductImageUploadStep(input);
    return new WorkflowResponse(upload);
  }
);
