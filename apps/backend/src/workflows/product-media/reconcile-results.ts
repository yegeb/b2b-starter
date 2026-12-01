import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import {
  decideProductImageUpload,
  IMAGE_RESULT_MAX_BYTES,
  imageResultKey,
  InvalidImageResultError,
  parseImageResult,
  PRODUCT_MEDIA_MODULE,
  productDerivativeKeyPrefix,
  ProductImageProcessingErrorCode,
  ProductImageUploadRecord,
  ProductImageUploadStatus,
  productMediaLockKey,
  ProductMediaModuleService,
  type ImageResultDerivative,
} from "../../modules/product-media";
import {
  CloudStorageBucket,
  ObjectTooLargeError,
} from "../../utils/cloud-storage";
import {
  failProductImageUploadProcessingWorkflow,
  supersedeProductImageUploadWorkflow,
} from "./workflows/end-processed-product-image-upload";
import { publishProductImageUploadWorkflow } from "./workflows/publish-product-image-upload";

/**
 * Worker pass that reconciles the image processing results with the
 * catalog (CMPE 48A task I4).
 *
 * The image function (I3) writes one private result for each original
 * generation. The pass reads the result of each `pending` upload at the key
 * of its stored original and generation, so a result of another upload or
 * of another generation never matches. Under the media lock of the product,
 * the pass first decides whether the upload is still the current upload of
 * the product (`decideProductImageUpload`):
 *
 * - A newer upload has an original: the upload becomes `superseded` without
 *   a read of its result, so a late result of an older upload never
 *   replaces a newer image.
 * - A newer upload is still `uploading`: the upload waits for a later pass.
 * - The upload is current: the pass reads its result.
 *   - No result: the upload waits, until the result deadline. Then it
 *     becomes `failed` with `RESULT_MISSING`.
 *   - A `failed` result: the upload becomes `failed` with its code.
 *   - A result that is not valid for the upload, or whose derivatives are
 *     not the stored objects: the upload becomes `failed`.
 *   - A valid `succeeded` result: `publishProductImageUploadWorkflow`
 *     publishes the derivatives to the product, and the upload becomes
 *     `published`.
 *
 * Every state is in PostgreSQL and in Cloud Storage, so a pass after a
 * worker restart repeats the same decisions. An error on one upload, such
 * as a failed storage request, leaves it `pending` for the next pass.
 */

/**
 * The result deadline after the original was stored. The trigger delivers
 * an event for at most 24 hours, and the image function writes a failed
 * result with `EXPIRED` for an event older than 23 hours. One more hour
 * leaves a margin, so a missing result after this delay never comes.
 */
export const PRODUCT_IMAGE_RESULT_DEADLINE_MS = 25 * 60 * 60 * 1000;

/** The number of `pending` rows that the pass reads at a time. */
export const PRODUCT_IMAGE_RESULT_RECONCILIATION_PAGE_SIZE = 100;

/** The longest wait for the media lock of one product, in seconds. */
export const PRODUCT_MEDIA_LOCK_TIMEOUT_SECONDS = 30;

/** The failure code of an upload whose product was deleted. */
export const PRODUCT_NOT_FOUND_CODE = "PRODUCT_NOT_FOUND";

export type ProductImageResultReconciliationOptions = {
  resultDeadlineMs?: number;
  pageSize?: number;
};

export type ProductImageResultReconciliationStats = {
  /** The `pending` rows that the pass read. */
  uploads: number;
  published: number;
  failed: number;
  superseded: number;
  /** A newer upload is still `uploading`. */
  deferred: number;
  /** No result exists yet. */
  waiting: number;
  /** The rows that stay for the next pass after an error. */
  errors: number;
};

type Outcome = Exclude<
  keyof ProductImageResultReconciliationStats,
  "uploads" | "errors"
>;

type ProcessedImages = NonNullable<
  ProductMediaModuleService["processedImages"]
>;

/** Why a derivative is not the object that the result names, or undefined. */
const derivativeMismatch = async (
  catalog: CloudStorageBucket,
  derivative: ImageResultDerivative
): Promise<string | undefined> => {
  const stored = await catalog.getObject(derivative.key);
  const name = `gs://${catalog.name}/${derivative.key}`;
  if (!stored) {
    return `${name} does not exist`;
  }
  if (stored.generation !== derivative.generation) {
    return `${name} has generation ${stored.generation}, not ${derivative.generation}`;
  }
  if (stored.contentType !== derivative.content_type) {
    return `${name} has type ${stored.contentType}, not ${derivative.content_type}`;
  }
  if (stored.size !== derivative.size) {
    return `${name} has ${stored.size} bytes, not ${derivative.size}`;
  }
  if (stored.md5Hash !== derivative.md5_hash) {
    return `${name} has MD5 ${stored.md5Hash ?? "none"}, not ${derivative.md5_hash}`;
  }
  return undefined;
};

const reconcileUpload = async (
  container: MedusaContainer,
  productMedia: ProductMediaModuleService,
  images: ProcessedImages,
  upload: ProductImageUploadRecord,
  resultDeadlineMs: number
): Promise<Outcome | undefined> => {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const current = await productMedia.getProductImageUpload(upload.id);
  if (current?.status !== ProductImageUploadStatus.PENDING) {
    return undefined;
  }
  const decision = decideProductImageUpload(
    current,
    await productMedia.listNewerProductImageUploads(
      current.product_id,
      current.expected_media_version
    )
  );
  if (decision.action === "defer") {
    return "deferred";
  }
  if (decision.action === "supersede") {
    await supersedeProductImageUploadWorkflow(container).run({
      input: { id: current.id, superseded_by: decision.superseded_by },
    });
    logger.info(
      `Product image upload ${current.id} of product ${current.product_id} ` +
        `was superseded by ${decision.superseded_by} and is not published`
    );
    return "superseded";
  }

  const fail = async (
    code: string,
    reason: string,
    resultGeneration: string | null
  ): Promise<Outcome> => {
    await failProductImageUploadProcessingWorkflow(container).run({
      input: {
        id: current.id,
        result_generation: resultGeneration,
        code,
        reason,
      },
    });
    logger.warn(
      `Product image upload ${current.id} of product ${current.product_id} failed: ${code}`
    );
    return "failed";
  };

  const key = imageResultKey({
    object_key: current.object_key,
    object_generation: current.object_generation!,
  });
  const stored = await images.results.getObject(key);
  if (!stored) {
    const age = Date.now() - (current.stored_at ?? current.created_at).getTime();
    if (age >= resultDeadlineMs) {
      return fail(
        ProductImageProcessingErrorCode.RESULT_MISSING,
        `No result exists at gs://${images.results.name}/${key} ` +
          `${Math.floor(age / 60_000)} minutes after the original was stored`,
        null
      );
    }
    return "waiting";
  }

  let result: ReturnType<typeof parseImageResult>;
  try {
    const content = await images.results.readObject(
      key,
      stored.generation,
      IMAGE_RESULT_MAX_BYTES
    );
    result = parseImageResult(
      content,
      {
        id: current.id,
        product_id: current.product_id,
        object_bucket: current.object_bucket,
        object_key: current.object_key,
        object_generation: current.object_generation!,
      },
      images.catalog.name
    );
  } catch (error) {
    if (
      error instanceof InvalidImageResultError ||
      error instanceof ObjectTooLargeError
    ) {
      return fail(
        ProductImageProcessingErrorCode.INVALID_RESULT,
        `${ProductImageProcessingErrorCode.INVALID_RESULT}: ${error.message}`,
        stored.generation
      );
    }
    throw error;
  }
  if (result.status === "failed") {
    return fail(result.code, result.reason, stored.generation);
  }

  for (const derivative of [result.thumbnail, result.image]) {
    const mismatch = await derivativeMismatch(images.catalog, derivative);
    if (mismatch) {
      return fail(
        ProductImageProcessingErrorCode.DERIVATIVE_MISMATCH,
        `${ProductImageProcessingErrorCode.DERIVATIVE_MISMATCH}: ${mismatch}`,
        stored.generation
      );
    }
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id"],
    filters: { id: current.product_id },
  });
  if (!products.length) {
    return fail(
      PRODUCT_NOT_FOUND_CODE,
      `${PRODUCT_NOT_FOUND_CODE}: product ${current.product_id} does not exist`,
      stored.generation
    );
  }

  const thumbnailUrl = images.catalogUrl(result.thumbnail.key);
  const imageUrl = images.catalogUrl(result.image.key);
  await publishProductImageUploadWorkflow(container).run({
    input: {
      upload_id: current.id,
      product_id: current.product_id,
      result_generation: stored.generation,
      thumbnail_url: thumbnailUrl,
      image_url: imageUrl,
      derivative_url_prefix: images.catalogUrl(
        productDerivativeKeyPrefix(current.product_id)
      ),
    },
  });
  logger.info(
    `Product image upload ${current.id} published to product ${current.product_id} ` +
      `with media version ${current.expected_media_version}`
  );
  return "published";
};

/**
 * Reconcile every `pending` upload once. An error on one upload leaves it
 * `pending` for the next pass and does not stop the pass.
 */
export async function reconcileProductImageResults(
  container: MedusaContainer,
  options: ProductImageResultReconciliationOptions = {}
): Promise<ProductImageResultReconciliationStats> {
  const productMedia =
    container.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
  const locking = container.resolve(Modules.LOCKING);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const stats: ProductImageResultReconciliationStats = {
    uploads: 0,
    published: 0,
    failed: 0,
    superseded: 0,
    deferred: 0,
    waiting: 0,
    errors: 0,
  };
  const images = productMedia.processedImages;
  if (!images) {
    return stats;
  }
  const resultDeadlineMs =
    options.resultDeadlineMs ?? PRODUCT_IMAGE_RESULT_DEADLINE_MS;
  const pageSize =
    options.pageSize ?? PRODUCT_IMAGE_RESULT_RECONCILIATION_PAGE_SIZE;
  let afterId: string | undefined;
  for (;;) {
    const page = await productMedia.listPendingProductImageUploads({
      after_id: afterId,
      take: pageSize,
    });
    for (const upload of page) {
      stats.uploads += 1;
      try {
        const outcome = await locking.execute(
          productMediaLockKey(upload.product_id),
          () =>
            reconcileUpload(
              container,
              productMedia,
              images,
              upload,
              resultDeadlineMs
            ),
          { timeout: PRODUCT_MEDIA_LOCK_TIMEOUT_SECONDS }
        );
        if (outcome) {
          stats[outcome] += 1;
        }
      } catch (error) {
        stats.errors += 1;
        logger.error(
          `Product image upload ${upload.id} was not reconciled, so the next pass tries again: ${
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
  if (stats.published || stats.failed || stats.superseded || stats.errors) {
    logger.info(
      `Product image result reconciliation uploads=${stats.uploads} ` +
        `published=${stats.published} failed=${stats.failed} ` +
        `superseded=${stats.superseded} deferred=${stats.deferred} ` +
        `waiting=${stats.waiting} errors=${stats.errors}`
    );
  }
  return stats;
}
