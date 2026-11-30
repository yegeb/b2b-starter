import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  PRODUCT_MEDIA_MODULE,
  ProductImageUploadRecord,
  ProductMediaModuleService,
} from "../../modules/product-media";
import {
  CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
  CloudStorageBucket,
} from "../../utils/cloud-storage";
import { completeProductImageUploadWorkflow } from "./workflows/complete-product-image-upload";
import { discardProductImageUploadWorkflow } from "./workflows/discard-product-image-upload";

/**
 * Worker pass that settles product image uploads (CMPE 48A task I1).
 *
 * An `uploading` row normally ends in the request that reserved it. A row
 * stays `uploading` when the API cannot know whether the original exists,
 * for example after a write timeout, or when the request stops before it
 * ends the row. The pass reads the object key of each such row:
 *
 * - The object exists: the upload becomes `pending` with the object
 *   generation and size, as after a successful request.
 * - No object exists: the row is deleted, as after a rejected request.
 *
 * A row qualifies when its `failed_at` is older than the settle delay or
 * its `created_at` is older than the abandon delay. Before that, a write
 * can still store the original, so the pass leaves the row.
 */

/**
 * The settle delay of a row with `failed_at`. When the API sets `failed_at`,
 * the storage client has stopped each request of the write. Cloud Storage
 * stores an object only from a request whose complete body arrived, within
 * the request timeout. Twice that timeout leaves a margin.
 */
export const PRODUCT_IMAGE_UPLOAD_SETTLE_AFTER_MS =
  2 * CLOUD_STORAGE_REQUEST_TIMEOUT_MS;

/**
 * The abandon delay of a row without `failed_at`, for example after a failed
 * discard or a stopped API process. No upload request runs this long: Node
 * ends a request whose body takes longer than its 300 s `requestTimeout`,
 * and the storage client sends a write once and stops it after its 60 s
 * request timeout.
 */
export const PRODUCT_IMAGE_UPLOAD_ABANDON_AFTER_MS = 60 * 60 * 1000;

/** The number of rows that the pass reads at a time. */
export const PRODUCT_IMAGE_UPLOAD_RECONCILIATION_PAGE_SIZE = 100;

export type ProductImageUploadReconciliationOptions = {
  settleAfterMs?: number;
  abandonAfterMs?: number;
  pageSize?: number;
};

export type ProductImageUploadReconciliationStats = {
  /** The rows that qualified. */
  uploads: number;
  /** The rows that became `pending`. */
  stored: number;
  /** The rows that were deleted. */
  discarded: number;
  /** The rows that stay for the next pass after an error. */
  failed: number;
};

const settleUpload = async (
  container: MedusaContainer,
  originals: CloudStorageBucket,
  upload: ProductImageUploadRecord
): Promise<"stored" | "discarded"> => {
  const bucket =
    upload.object_bucket === originals.name
      ? originals
      : new CloudStorageBucket(originals.storage, upload.object_bucket);
  const original = await bucket.getObject(upload.object_key);
  if (original) {
    await completeProductImageUploadWorkflow(container).run({
      input: {
        id: upload.id,
        object_generation: original.generation,
        size: original.size,
      },
    });
    return "stored";
  }
  await discardProductImageUploadWorkflow(container).run({
    input: { id: upload.id },
  });
  return "discarded";
};

/**
 * Settle every qualifying `uploading` row once. An error on one row leaves
 * that row for the next pass and does not stop the pass.
 */
export async function reconcileProductImageUploads(
  container: MedusaContainer,
  options: ProductImageUploadReconciliationOptions = {}
): Promise<ProductImageUploadReconciliationStats> {
  const productMedia =
    container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const stats: ProductImageUploadReconciliationStats = {
    uploads: 0,
    stored: 0,
    discarded: 0,
    failed: 0,
  };
  const originals = productMedia.originals;
  if (!originals) {
    return stats;
  }
  const pageSize =
    options.pageSize ?? PRODUCT_IMAGE_UPLOAD_RECONCILIATION_PAGE_SIZE;
  let afterId: string | undefined;
  for (;;) {
    const page = await productMedia.listUnsettledProductImageUploads({
      settle_after_ms:
        options.settleAfterMs ?? PRODUCT_IMAGE_UPLOAD_SETTLE_AFTER_MS,
      abandon_after_ms:
        options.abandonAfterMs ?? PRODUCT_IMAGE_UPLOAD_ABANDON_AFTER_MS,
      after_id: afterId,
      take: pageSize,
    });
    for (const upload of page) {
      stats.uploads += 1;
      try {
        stats[await settleUpload(container, originals, upload)] += 1;
      } catch (error) {
        stats.failed += 1;
        logger.error(
          `Product image upload ${upload.id} was not settled, so the next pass tries again: ${
            (error as Error).message
          }`
        );
      }
    }
    if (page.length < pageSize) {
      break;
    }
    afterId = page[page.length - 1].id;
  }
  if (stats.uploads) {
    logger.info(
      `Product image upload reconciliation uploads=${stats.uploads} ` +
        `stored=${stats.stored} discarded=${stats.discarded} failed=${stats.failed}`
    );
  }
  return stats;
}
