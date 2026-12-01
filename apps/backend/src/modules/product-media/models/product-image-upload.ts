import { model } from "@medusajs/framework/utils";
import { PRODUCT_IMAGE_TYPES } from "../originals";

export const ProductImageUploadStatus = {
  /** The API reserved the upload and streams the original. */
  UPLOADING: "uploading",
  /** The original is stored. The image function and the worker follow. */
  PENDING: "pending",
  /** The worker published the derivatives of this upload to the product (I4). */
  PUBLISHED: "published",
  /**
   * The upload has no catalog image: the image function rejected the
   * original, the result is not valid, or no result came in time (I4).
   */
  FAILED: "failed",
  /** A newer upload of the product replaced this upload before it published (I4). */
  SUPERSEDED: "superseded",
} as const;

export type ProductImageUploadStatus =
  (typeof ProductImageUploadStatus)[keyof typeof ProductImageUploadStatus];

/**
 * One merchant upload of a product image original (CMPE 48A task I1).
 *
 * The API reserves the row before it writes the original, with status
 * `uploading`, the next `expected_media_version` of the product and the
 * object key. After the bucket stores the original, the row becomes
 * `pending` with the object generation, the size and `stored_at`.
 *
 * When the file is rejected or the client stops sending, no original can
 * exist, and the API deletes the row at once. When the write or the
 * completion fails in another way, the original can exist or can still
 * appear, for example when Cloud Storage commits a write after the client
 * timed out. The API then keeps the row `uploading` and sets `failed_at` and
 * `failure`. The worker settles each `uploading` row that has `failed_at`
 * older than the settle delay, or `created_at` older than the abandon delay:
 * it marks the upload stored when the object exists and deletes the row
 * when no object exists. See `src/workflows/product-media/reconcile-uploads.ts`.
 *
 * `expected_media_version` is the media version that the product gets when
 * the worker publishes this upload (I4). It is one more than the highest
 * version of the other uploads of the product. A later upload of the same
 * product has a higher version, so the worker can drop the result of an
 * older upload. The product images and thumbnail stay unchanged until then.
 *
 * The worker reads the result of each `pending` row (I4). The row then ends
 * `published` with the catalog URLs, `failed` with an error code, or
 * `superseded` with the newer upload. `processed_at` records that time.
 * See `src/workflows/product-media/reconcile-results.ts`.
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
    /**
     * When the write or the completion failed in a way that can leave the
     * original. The worker settles the row after the settle delay.
     */
    failed_at: model.dateTime().nullable(),
    /** The error message of that failure. */
    failure: model.text().nullable(),
    /** When the worker ended a `pending` row (I4). */
    processed_at: model.dateTime().nullable(),
    /** The generation of the result object that the worker read (I4). */
    result_generation: model.text().nullable(),
    /** The failure code of a `failed` row, such as `DECODED_TOO_LARGE` (I4). */
    processing_error_code: model.text().nullable(),
    /** The reason of a `failed` row, without file contents (I4). */
    processing_error: model.text().nullable(),
    /** The newer upload that replaced a `superseded` row (I4). */
    superseded_by: model.text().nullable(),
    /** The catalog URL of the 320 px derivative, the product thumbnail (I4). */
    thumbnail_url: model.text().nullable(),
    /** The catalog URL of the 1024 px derivative, a product image (I4). */
    image_url: model.text().nullable(),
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
    {
      // The worker pages through the `uploading` rows in `id` order.
      name: "IDX_product_image_upload_uploading_id",
      on: ["id"],
      where: { status: ProductImageUploadStatus.UPLOADING },
    },
    {
      // The worker pages through the `pending` rows in `id` order (I4).
      name: "IDX_product_image_upload_pending_id",
      on: ["id"],
      where: { status: ProductImageUploadStatus.PENDING },
    },
  ]);
