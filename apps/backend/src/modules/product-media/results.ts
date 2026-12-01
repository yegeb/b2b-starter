import { MedusaError } from "@medusajs/framework/utils";
import { ProductImageUploadStatus } from "./models";

/**
 * The private processing results of the image function (CMPE 48A tasks I3
 * and I4).
 *
 * The image function (`apps/functions/src/image`) writes one result for each
 * original generation, and the worker reads it:
 *
 * | Object     | Bucket  | Key                                                          |
 * | ---------- | ------- | ------------------------------------------------------------ |
 * | Original   | private | `products/<product_id>/uploads/<upload_id>.<jpg\|png>`       |
 * | Derivative | catalog | `products/<product_id>/uploads/<upload_id>/<generation>/<320\|1024>.webp` |
 * | Result     | private | `products/<product_id>/uploads/<upload_id>/<generation>.json` |
 *
 * The worker selects every key from the upload row, never from the result:
 * the object key and the generation of the stored original. A result must
 * name exactly that original and those derivative keys, or the worker does
 * not publish it. `apps/functions/fixtures/images/v1/results.json` holds one
 * result of each status that both packages test.
 */

/** The result object version that the image function writes. */
export const IMAGE_RESULT_VERSION = 1;

/** The largest result object that the worker reads. */
export const IMAGE_RESULT_MAX_BYTES = 64 * 1024;

export const DERIVATIVE_CONTENT_TYPE = "image/webp";

/**
 * The derivatives of each original, from the smallest box to the largest,
 * with the byte caps of the image function.
 *
 * The worker publishes the 1024 px derivative as the product thumbnail and
 * as the first product image, as the seeded catalog uses one image for both.
 * The storefront shows a thumbnail at the full width of a product card, up
 * to 440 CSS pixels, so a 320 px thumbnail would be blurred on a high-density
 * screen. One URL for both also keeps one entry in the Admin media list. The
 * 320 px derivative stays in the catalog for a later responsive image.
 */
export const PRODUCT_IMAGE_DERIVATIVES = [
  { maxDimension: 320, maxBytes: 256 * 1024 },
  { maxDimension: 1024, maxBytes: 2 * 1024 * 1024 },
] as const;

/** The failure codes that the worker sets itself. */
export const ProductImageProcessingErrorCode = {
  /** The result does not decode or does not describe this upload. */
  INVALID_RESULT: "INVALID_RESULT",
  /** No result exists after the result deadline. */
  RESULT_MISSING: "RESULT_MISSING",
  /** A derivative of a `succeeded` result is not the object it names. */
  DERIVATIVE_MISMATCH: "DERIVATIVE_MISMATCH",
} as const;

/** The longest failure reason that an upload row keeps. */
export const PROCESSING_ERROR_MAX_LENGTH = 1_000;

/** The fields of an upload row that select its result. */
export type ImageResultUpload = {
  id: string;
  product_id: string;
  object_bucket: string;
  object_key: string;
  object_generation: string;
};

/** One derivative of a `succeeded` result, checked against the upload. */
export type ImageResultDerivative = {
  max_dimension: number;
  bucket: string;
  key: string;
  generation: string;
  content_type: string;
  size: number;
  width: number;
  height: number;
  md5_hash: string;
};

export type ParsedImageResult =
  | {
      status: "succeeded";
      /** The 320 px derivative. */
      small: ImageResultDerivative;
      /** The 1024 px derivative. */
      image: ImageResultDerivative;
    }
  | {
      status: "failed";
      code: string;
      reason: string;
    };

/** The result exists, but the worker cannot publish it. */
export class InvalidImageResultError extends MedusaError {
  constructor(message: string) {
    super(MedusaError.Types.INVALID_DATA, message);
    this.name = "InvalidImageResultError";
  }
}

/** The original key without its extension. Every other key starts with it. */
export const originalKeyBase = (objectKey: string): string => {
  // The product and the upload are Medusa IDs: a prefix, `_` and a ULID.
  const match =
    /^(products\/[A-Za-z0-9]+_[A-Za-z0-9]+\/uploads\/[A-Za-z0-9]+_[A-Za-z0-9]+)\.(jpg|png)$/.exec(
      objectKey
    );
  if (!match) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${objectKey} is not the key of a product image original`
    );
  }
  return match[1];
};

/** The private key of the result of the stored original of an upload. */
export const imageResultKey = (
  upload: Pick<ImageResultUpload, "object_key" | "object_generation">
): string =>
  `${originalKeyBase(upload.object_key)}/${upload.object_generation}.json`;

/** The catalog key of one derivative of the stored original of an upload. */
export const imageDerivativeKey = (
  upload: Pick<ImageResultUpload, "object_key" | "object_generation">,
  maxDimension: number
): string =>
  `${originalKeyBase(upload.object_key)}/${upload.object_generation}/${maxDimension}.webp`;

/**
 * The catalog key prefix of every derivative of a product. A published
 * upload replaces the product images under this prefix and keeps the
 * other images, such as seeded images and stock Admin uploads.
 */
export const productDerivativeKeyPrefix = (productId: string): string =>
  `products/${productId}/uploads/`;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const GENERATION = /^[1-9][0-9]{0,18}$/;
// A base64 MD5 digest: 16 bytes.
const MD5_HASH = /^[A-Za-z0-9+/]{22}==$/;
const FAILURE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

const invalid = (message: string) => new InvalidImageResultError(message);

const expectEqual = (name: string, actual: unknown, expected: string) => {
  if (actual !== expected) {
    throw invalid(`${name} is ${JSON.stringify(actual)}, not ${expected}`);
  }
};

const positiveInteger = (name: string, value: unknown, max: number) => {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw invalid(`${name} must be a positive integer`);
  }
  if ((value as number) > max) {
    throw invalid(`${name} ${value as number} is above ${max}`);
  }
  return value as number;
};

const parseDerivative = (
  value: unknown,
  expected: { bucket: string; key: string; maxDimension: number; maxBytes: number }
): ImageResultDerivative => {
  const name = `derivatives[${expected.maxDimension}]`;
  if (!isObject(value)) {
    throw invalid(`${name} must be an object`);
  }
  if (value.max_dimension !== expected.maxDimension) {
    throw invalid(
      `${name}.max_dimension is ${JSON.stringify(value.max_dimension)}, not ${expected.maxDimension}`
    );
  }
  expectEqual(`${name}.bucket`, value.bucket, expected.bucket);
  expectEqual(`${name}.key`, value.key, expected.key);
  expectEqual(
    `${name}.content_type`,
    value.content_type,
    DERIVATIVE_CONTENT_TYPE
  );
  if (typeof value.generation !== "string" || !GENERATION.test(value.generation)) {
    throw invalid(`${name}.generation must be a decimal generation number`);
  }
  if (typeof value.md5_hash !== "string" || !MD5_HASH.test(value.md5_hash)) {
    throw invalid(`${name}.md5_hash must be a base64 MD5 digest`);
  }
  return {
    max_dimension: expected.maxDimension,
    bucket: expected.bucket,
    key: expected.key,
    generation: value.generation,
    content_type: DERIVATIVE_CONTENT_TYPE,
    size: positiveInteger(`${name}.size`, value.size, expected.maxBytes),
    width: positiveInteger(`${name}.width`, value.width, expected.maxDimension),
    height: positiveInteger(
      `${name}.height`,
      value.height,
      expected.maxDimension
    ),
    md5_hash: value.md5_hash,
  };
};

/**
 * Parse the result object of an upload and check that it describes the
 * stored original of the upload. A `succeeded` result must also name the
 * two derivative keys of that original in `catalogBucket`, with sizes and
 * dimensions within the bounds of the image function.
 *
 * Throws `InvalidImageResultError` for any other content.
 */
export const parseImageResult = (
  content: Buffer,
  upload: ImageResultUpload,
  catalogBucket: string
): ParsedImageResult => {
  let result: unknown;
  try {
    result = JSON.parse(content.toString("utf8"));
  } catch {
    throw invalid("The result is not JSON");
  }
  if (!isObject(result)) {
    throw invalid("The result must be a JSON object");
  }
  if (result.version !== IMAGE_RESULT_VERSION) {
    throw invalid(
      `version is ${JSON.stringify(result.version)}, not ${IMAGE_RESULT_VERSION}`
    );
  }
  const original = result.original;
  if (!isObject(original)) {
    throw invalid("original must be an object");
  }
  expectEqual("original.bucket", original.bucket, upload.object_bucket);
  expectEqual("original.key", original.key, upload.object_key);
  expectEqual(
    "original.generation",
    original.generation,
    upload.object_generation
  );
  expectEqual("original.product_id", original.product_id, upload.product_id);
  expectEqual("original.upload_id", original.upload_id, upload.id);

  if (result.status === "failed") {
    const failure = result.failure;
    if (!isObject(failure)) {
      throw invalid("failure must be an object");
    }
    if (typeof failure.code !== "string" || !FAILURE_CODE.test(failure.code)) {
      throw invalid("failure.code must be an upper-case code");
    }
    if (typeof failure.reason !== "string" || !failure.reason.trim()) {
      throw invalid("failure.reason must be a non-empty string");
    }
    return {
      status: "failed",
      code: failure.code,
      reason: failure.reason.trim().slice(0, PROCESSING_ERROR_MAX_LENGTH),
    };
  }
  if (result.status !== "succeeded") {
    throw invalid(
      `status is ${JSON.stringify(result.status)}, not succeeded or failed`
    );
  }
  const derivatives = result.derivatives;
  if (
    !Array.isArray(derivatives) ||
    derivatives.length !== PRODUCT_IMAGE_DERIVATIVES.length
  ) {
    throw invalid(
      `derivatives must hold ${PRODUCT_IMAGE_DERIVATIVES.length} derivatives`
    );
  }
  const [small, image] = PRODUCT_IMAGE_DERIVATIVES.map((box, index) =>
    parseDerivative(derivatives[index], {
      bucket: catalogBucket,
      key: imageDerivativeKey(upload, box.maxDimension),
      ...box,
    })
  );
  return { status: "succeeded", small, image };
};

/** The fields of an upload row that the publication decision reads. */
export type UploadVersion = {
  id: string;
  status: ProductImageUploadStatus;
  expected_media_version: number;
};

export type ProductImageUploadDecision =
  /** The upload is the current upload of the product. Read its result. */
  | { action: "process" }
  /**
   * A newer upload is still `uploading`. It can still end without an
   * original, so the worker decides in a later pass.
   */
  | { action: "defer"; waiting_for: string }
  /** A newer upload has an original. This upload never publishes. */
  | { action: "supersede"; superseded_by: string };

/**
 * Decide whether the worker may publish a `pending` upload.
 *
 * The current upload of a product is its upload with the highest
 * `expected_media_version`. Only the current upload publishes, so the result
 * of an older upload never replaces the image of a newer one, whatever the
 * order in which the results arrive.
 *
 * - No newer upload exists: the upload is current.
 * - A newer upload has an original (any status but `uploading`): the newest
 *   such upload supersedes this one.
 * - Every newer upload is still `uploading`: the API can still discard each
 *   of them, so the decision waits for a later pass.
 *
 * `newer` holds the other uploads of the product with a higher version.
 */
export const decideProductImageUpload = (
  upload: UploadVersion,
  newer: UploadVersion[]
): ProductImageUploadDecision => {
  const later = newer
    .filter((other) => other.expected_media_version > upload.expected_media_version)
    .sort((a, b) => b.expected_media_version - a.expected_media_version);
  if (!later.length) {
    return { action: "process" };
  }
  const stored = later.find(
    (other) => other.status !== ProductImageUploadStatus.UPLOADING
  );
  if (stored) {
    return { action: "supersede", superseded_by: stored.id };
  }
  return { action: "defer", waiting_for: later[0].id };
};

/**
 * The product images after an upload publishes: the 1024 px derivative of
 * the upload first, then every other image of the product in its order,
 * without the derivatives of earlier uploads of the product.
 *
 * Every image that stays keeps its ID, so the product module updates it in
 * place and the records that refer to it, such as variant images, stay.
 */
export const publishedProductImages = (
  current: { id: string; url: string }[],
  imageUrl: string,
  derivativeUrlPrefix: string
): { id?: string; url: string }[] => {
  const published = current.find((image) => image.url === imageUrl);
  return [
    published ? { id: published.id, url: imageUrl } : { url: imageUrl },
    ...current
      .filter(
        (image) =>
          image.url !== imageUrl && !image.url.startsWith(derivativeUrlPrefix)
      )
      .map((image) => ({ id: image.id, url: image.url })),
  ];
};
