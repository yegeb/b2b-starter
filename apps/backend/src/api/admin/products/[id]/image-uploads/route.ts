import type {
  AuthenticatedMedusaRequest,
  MedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";
import type { StoredObject } from "../../../../../utils/cloud-storage";
import {
  parseProductImageType,
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_MEDIA_MODULE,
  ProductImageGuard,
  ProductImageRejection,
  ProductImageUploadRecord,
  ProductMediaModuleService,
  tooLarge,
  unsupportedType,
} from "../../../../../modules/product-media";
import {
  completeProductImageUploadWorkflow,
  discardProductImageUploadWorkflow,
  markProductImageUploadFailedWorkflow,
  reserveProductImageUploadWorkflow,
} from "../../../../../workflows/product-media";

/**
 * Stop reading the request into `guard` and discard the rest of the body.
 * The connection then stays usable, so the client reads the response.
 */
const releaseBody = (req: MedusaRequest, guard?: ProductImageGuard) => {
  if (guard) {
    req.unpipe(guard);
  }
  req.resume();
};

const reject = (
  req: MedusaRequest,
  res: MedusaResponse,
  rejection: ProductImageRejection,
  guard?: ProductImageGuard
) => {
  releaseBody(req, guard);
  res.status(rejection.status).json({
    type: rejection.type,
    code: rejection.reason,
    message: rejection.message,
  });
};

/**
 * Upload one product image original (CMPE 48A task I1).
 *
 * The request body is the raw JPEG or PNG file, and `Content-Type` names its
 * type. The route checks, in this order:
 *
 * 1. The product exists: otherwise 404.
 * 2. `Content-Type` is `image/jpeg` or `image/png`: otherwise 415.
 * 3. `Content-Length`, when present, is at most 5 MiB: otherwise 413.
 * 4. The first bytes match the declared type: otherwise 415. An empty body
 *    gets 400.
 *
 * Only then does it reserve the upload with the next media version of the
 * product and stream the original into the private originals bucket. It
 * counts the bytes while they stream and stops at 5 MiB plus one byte with
 * 413. A rejected or interrupted upload leaves no object and no upload
 * row. When the write or the completion fails in another way, the original
 * can exist or can still appear, for example after a write timeout. The row
 * then stays `uploading` with `failed_at`, and the worker settles it: see
 * `src/workflows/product-media/reconcile-uploads.ts`. The product images
 * and thumbnail stay unchanged: the worker publishes the processed image
 * later (I4).
 */
export const POST = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const productMedia =
    req.scope.resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER);
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const { id: productId } = req.params;

  const originals = productMedia.originals;
  if (!originals) {
    releaseBody(req);
    res.status(503).json({
      type: MedusaError.Types.NOT_ALLOWED,
      message: "Product image uploads are not configured on this server",
    });
    return;
  }

  const {
    data: [product],
  } = await query.graph({
    entity: "product",
    fields: ["id"],
    filters: { id: productId },
  });
  if (!product) {
    releaseBody(req);
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Product with id: ${productId} was not found`
    );
  }

  const declaredType = parseProductImageType(req.headers["content-type"]);
  if (!declaredType) {
    reject(req, res, unsupportedType());
    return;
  }
  const declaredLength = Number(req.headers["content-length"]);
  if (declaredLength > PRODUCT_IMAGE_MAX_BYTES) {
    reject(req, res, tooLarge(PRODUCT_IMAGE_MAX_BYTES));
    return;
  }

  const guard = new ProductImageGuard(declaredType, PRODUCT_IMAGE_MAX_BYTES);
  // A client that closes the connection early gets no response.
  const closedByClient = new MedusaError(
    MedusaError.Types.UNEXPECTED_STATE,
    "The client closed the upload before the body was complete"
  );
  const stopOnAbort = () => {
    if (!req.complete) {
      guard.destroy(closedByClient);
    }
  };
  req.once("close", stopOnAbort);
  req.once("error", stopOnAbort);
  req.pipe(guard);

  try {
    await guard.ready;
  } catch (error) {
    if (error instanceof ProductImageRejection) {
      reject(req, res, error, guard);
      return;
    }
    releaseBody(req, guard);
    if (error === closedByClient) {
      return;
    }
    throw error;
  }

  let upload: ProductImageUploadRecord;
  try {
    ({ result: upload } = await reserveProductImageUploadWorkflow(
      req.scope
    ).run({
      input: {
        product_id: productId,
        content_type: declaredType,
        object_bucket: originals.name,
        created_by: req.auth_context.actor_id,
      },
    }));
  } catch (error) {
    releaseBody(req, guard);
    guard.destroy();
    throw error;
  }

  /** Delete the row of an upload that left no original. */
  const discard = async () => {
    try {
      await discardProductImageUploadWorkflow(req.scope).run({
        input: { id: upload.id },
      });
    } catch (error) {
      logger.error(
        `Product image upload ${upload.id} was not discarded, so the worker ` +
          `settles it after the abandon delay: ${(error as Error).message}`
      );
    }
  };

  /**
   * Keep the row of an upload whose original can exist or can still appear,
   * and record `failure`. The worker settles the row after the settle delay.
   */
  const keepForWorker = async (failure: unknown) => {
    // A failed workflow throws a plain object with a message, not an Error.
    const reason = (failure as { message?: unknown } | undefined)?.message;
    const message = typeof reason === "string" ? reason : String(failure);
    try {
      await markProductImageUploadFailedWorkflow(req.scope).run({
        input: { id: upload.id, failure: message },
      });
      logger.warn(
        `Product image upload ${upload.id} stays uploading until the worker ` +
          `settles it: ${message}`
      );
    } catch (error) {
      logger.error(
        `Product image upload ${upload.id} was not marked failed, so the ` +
          `worker settles it after the abandon delay: ${
            (error as Error).message
          }`
      );
    }
  };

  let stored: StoredObject;
  try {
    stored = await originals.createObject(upload.object_key, guard, {
      contentType: declaredType,
      metadata: {
        upload_id: upload.id,
        product_id: productId,
        expected_media_version: String(upload.expected_media_version),
      },
    });
  } catch (error) {
    releaseBody(req, guard);
    // The storage client reads the whole body before it sends the write. So
    // when the body fails, no write reached Cloud Storage and no original
    // can appear.
    if (error instanceof ProductImageRejection) {
      await discard();
      reject(req, res, error);
      return;
    }
    if (error === closedByClient) {
      await discard();
      logger.info(
        `Product image upload ${upload.id} discarded: ${closedByClient.message}`
      );
      return;
    }
    // Any other error can follow a write that Cloud Storage stores, also
    // after the client stopped waiting for it.
    await keepForWorker(error);
    throw error;
  }

  try {
    const { result } = await completeProductImageUploadWorkflow(req.scope).run({
      input: {
        id: upload.id,
        object_generation: stored.generation,
        size: stored.size,
      },
    });
    logger.info(
      `Product image upload ${result.id} of product ${productId} stored ` +
        `${stored.bucket}/${stored.key}#${stored.generation} ` +
        `(${stored.size} bytes, media version ${result.expected_media_version})`
    );
    res.status(201).json({ product_image_upload: result });
  } catch (error) {
    // The original exists, and the row can already be `pending` when only
    // the reply of the database failed. The worker stores the upload.
    await keepForWorker(error);
    throw error;
  }
};
