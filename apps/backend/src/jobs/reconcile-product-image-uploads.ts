import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { reconcileProductImageUploads } from "../workflows/product-media/reconcile-uploads";

/**
 * Worker pass that settles product image uploads (CMPE 48A task I1).
 *
 * Medusa runs scheduled jobs only in `worker` and `shared` processes. Every
 * minute the job settles each `uploading` row that the upload route could
 * not end: it marks the upload stored when the original exists and deletes
 * the row otherwise. One lock lets only one pass run at a time across the
 * workers that share Redis.
 *
 * Set `PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB=off` to stop the scheduled
 * pass in one process, for example in a test that runs the passes itself.
 */
export const PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB_ENV =
  "PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB";

export const PRODUCT_IMAGE_UPLOAD_RECONCILIATION_LOCK_KEY =
  "product-image-upload-reconciliation-pass";

export function isProductImageUploadReconciliationJobEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB_ENV]?.trim() !== "off";
}

export default async function reconcileProductImageUploadsJob(
  container: MedusaContainer
) {
  if (!isProductImageUploadReconciliationJobEnabled()) {
    return;
  }
  const locking = container.resolve(Modules.LOCKING);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  let acquired = false;
  try {
    await locking.execute(
      PRODUCT_IMAGE_UPLOAD_RECONCILIATION_LOCK_KEY,
      async () => {
        acquired = true;
        await reconcileProductImageUploads(container);
      },
      { timeout: 1 }
    );
  } catch (error) {
    if (!acquired) {
      logger.info(
        "Product image upload reconciliation skipped: another pass is running"
      );
      return;
    }
    throw error;
  }
}

export const config = {
  name: "reconcile-product-image-uploads",
  schedule: "* * * * *",
};
