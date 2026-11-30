import { model } from "@medusajs/framework/utils";
import { PRODUCT_IMAGE_TYPES } from "../originals";

export const ProductImageUploadStatus = {
  /** The API reserved the upload and streams the original. */
  UPLOADING: "uploading",
  /** The original is stored. The image function and the worker follow. */
  PENDING: "pending",
} as const;

export type ProductImageUploadStatus =
  (typeof ProductImageUploadStatus)[keyof typeof ProductImageUploadStatus];

/**
 * One merchant upload of a product image original (CMPE 48A task I1).
 *
 * The API reserves the row before it writes the original, with status
 * `uploading`, the next `expected_media_version` of the product and the
 * object key. After the bucket stores the original, the row becomes
 * `pending` with the object generation, the size and `stored_at`. When the
 * upload fails before that, the API deletes the original at the object key,
 * if the bucket has one, and then the row. When the original cannot be
 * deleted, the row stays `uploading` with the object key.
 *
 * `expected_media_version` is the media version that the product gets when
 * the worker publishes this upload (I4). It is one more than the highest
 * version of the other uploads of the product. A later upload of the same
 * product has a higher version, so the worker can drop the result of an
 * older upload. The product images and thumbnail stay unchanged until then.
 *
 * `product_id` refers to the product without a foreign key, as other
 * modules refer to commerce records.
 */
export const ProductImageUpload = model
  .define("product_image_upload", {
    id: model.id({ prefix: "imgup" }).primaryKey(),
    product_id: model.text(),
    expected_media_version: model.number(),
    status: model
      .enum(Object.values(ProductImageUploadStatus))
      .default(ProductImageUploadStatus.UPLOADING),
    /** The checked type of the original. */
    content_type: model.enum([...PRODUCT_IMAGE_TYPES]),
    object_bucket: model.text(),
    object_key: model.text(),
    /** The generation of the stored original, a decimal int64 string. */
    object_generation: model.text().nullable(),
    /** The size of the stored original in bytes. */
    size: model.number().nullable(),
    /** The authenticated Admin actor that started the upload. */
    created_by: model.text(),
    stored_at: model.dateTime().nullable(),
  })
  .indexes([
    {
      name: "IDX_product_image_upload_product_version_unique",
      on: ["product_id", "expected_media_version"],
      unique: true,
      where: null,
    },
    {
      name: "IDX_product_image_upload_object_key_unique",
      on: ["object_key"],
      unique: true,
      where: null,
    },
  ]);
