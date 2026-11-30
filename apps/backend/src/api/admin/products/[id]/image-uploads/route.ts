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
 * 413. A failed upload leaves no object and no upload row, also when the
 * bucket stored the original but the response was lost. The product
 * images and thumbnail stay unchanged: the worker publishes the processed
 * image later (I4).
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

  /**
   * Delete the original of this upload, if the bucket has one, and then the
   * upload row. A failed write can store the original, for example when
   * Cloud Storage commits it and the response is lost. So after each failure
   * the route checks the reserved key, which belongs only to this upload.
   * When the original stays, the row stays `uploading` with its key.
   */
  const discard = async () => {
    try {
      const original = await originals.getObject(upload.object_key);
      if (original) {
        await originals.deleteObject(original.key, original.generation);
      }
    } catch (error) {
      logger.error(
        `Product image upload ${upload.id} stays uploading: original ${
          upload.object_key
        } was not deleted: ${(error as Error).message}`
      );
      return;
    }
    try {
      await discardProductImageUploadWorkflow(req.scope).run({
        input: { id: upload.id },
      });
    } catch (error) {
      logger.error(
        `Product image upload ${upload.id} stays uploading: ${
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
    await discard();
    if (error instanceof ProductImageRejection) {
      reject(req, res, error);
      return;
    }
    if (error === closedByClient) {
      logger.info(
        `Product image upload ${upload.id} discarded: ${closedByClient.message}`
      );
      return;
    }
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
    await discard();
    throw error;
  }
};
