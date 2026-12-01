import { updateProductsWorkflow, useQueryGraphStep } from "@medusajs/core-flows";
import {
  createWorkflow,
  transform,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { publishedProductImages } from "../../../modules/product-media";
import { markProductImageUploadPublishedStep } from "../steps/end-processed-product-image-upload";

export type PublishProductImageUploadInput = {
  upload_id: string;
  product_id: string;
  /** The generation of the `succeeded` result. */
  result_generation: string;
  /** The catalog URL of the 320 px derivative. */
  thumbnail_url: string;
  /** The catalog URL of the 1024 px derivative. */
  image_url: string;
  /** The catalog URL prefix of every derivative of the product. */
  derivative_url_prefix: string;
};

/**
 * Publish the derivatives of the current upload of a product (CMPE 48A task
 * I4). The worker runs this workflow only under the media lock of the
 * product, after `decideProductImageUpload` chose the upload.
 *
 * 1. Read the product images.
 * 2. Update the product through the core `updateProductsWorkflow`: the
 *    320 px derivative becomes the thumbnail, and the 1024 px derivative
 *    becomes the first image. The derivatives of earlier uploads leave the
 *    images, and every other image stays in its order.
 * 3. Mark the upload `published`.
 *
 * The product update is idempotent, so a pass after a worker restart
 * between step 2 and step 3 repeats the update with the same images. When
 * step 3 fails, the core workflow restores the product.
 */
export const publishProductImageUploadWorkflow = createWorkflow(
  "publish-product-image-upload",
  function (input: PublishProductImageUploadInput) {
    const { data: products } = useQueryGraphStep({
      entity: "product",
      fields: ["id", "images.url", "images.rank"],
      filters: { id: input.product_id },
      options: { throwIfKeyNotFound: true },
    });

    const update = transform({ input, products }, ({ input, products }) => {
      const current = [...(products[0]?.images ?? [])]
        .filter((image): image is NonNullable<typeof image> => Boolean(image))
        .sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
      return {
        selector: { id: input.product_id },
        update: {
          thumbnail: input.thumbnail_url,
          images: publishedProductImages(
            current,
            input.image_url,
            input.derivative_url_prefix
          ),
        },
      };
    });

    updateProductsWorkflow.runAsStep({ input: update });

    const upload = markProductImageUploadPublishedStep({
      id: input.upload_id,
      result_generation: input.result_generation,
      thumbnail_url: input.thumbnail_url,
      image_url: input.image_url,
    });
    return new WorkflowResponse(upload);
  }
);
