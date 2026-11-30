import { DERIVATIVE_EXTENSION } from "./convert.ts";

/**
 * The private processing result of one original generation (CMPE 48A task
 * I3). The image function writes it, and the worker (I4) reads it.
 *
 * | Object     | Bucket  | Key                                                          |
 * | ---------- | ------- | ------------------------------------------------------------ |
 * | Original   | private | `products/<product_id>/uploads/<upload_id>.<jpg\|png>`       |
 * | Derivative | catalog | `products/<product_id>/uploads/<upload_id>/<generation>/<320\|1024>.webp` |
 * | Result     | private | `products/<product_id>/uploads/<upload_id>/<generation>.json` |
 *
 * `<generation>` is the generation of the original. Each key holds the
 * original object and its generation, so a newer generation gets new keys
 * and never touches the objects of an older one. Every write is create-only
 * with the `ifGenerationMatch: 0` precondition: the first result of a
 * generation stays, and a replay finds it.
 *
 * A `succeeded` result exists only after both derivatives exist, and it
 * names their generations. A `failed` result names a failure code. The
 * checks of the original run before any write, so a rejected original has
 * no derivative. Only `DERIVATIVE_CONFLICT`, an object of another original
 * at a derivative key, can follow the write of the other derivative. The
 * worker publishes a derivative only from a `succeeded` result of the
 * current upload.
 * `fixtures/images/v1/results.json` holds one result of each status.
 */

export const IMAGE_RESULT_VERSION = 1;

export const ImageResultStatus = {
  SUCCEEDED: "succeeded",
  FAILED: "failed",
} as const;

/** The original object generation of a result. */
export type ResultOriginal = {
  bucket: string;
  key: string;
  generation: string;
  product_id: string;
  upload_id: string;
  /** The object type, when the event names one. */
  content_type?: string;
  /** The object size in bytes. */
  size: number;
};

export type ResultDerivative = {
  /** The side of the square box that the derivative fits. */
  max_dimension: number;
  bucket: string;
  key: string;
  generation: string;
  content_type: string;
  size: number;
  width: number;
  height: number;
  /** The base64 MD5 digest of the stored object. */
  md5_hash: string;
};

export type SucceededImageResult = {
  version: typeof IMAGE_RESULT_VERSION;
  status: typeof ImageResultStatus.SUCCEEDED;
  original: ResultOriginal & { width: number; height: number };
  /** One derivative for each size, from the smallest box to the largest. */
  derivatives: ResultDerivative[];
  /** The CloudEvent whose delivery wrote the result. */
  event_id?: string;
  processed_at: string;
};

export type FailedImageResult = {
  version: typeof IMAGE_RESULT_VERSION;
  status: typeof ImageResultStatus.FAILED;
  original: ResultOriginal;
  failure: {
    code: string;
    /** `<CODE>: <redacted detail>`. */
    reason: string;
  };
  event_id?: string;
  processed_at: string;
};

export type ImageResult = SucceededImageResult | FailedImageResult;

/** The catalog key of one derivative of an original generation. */
export const derivativeKey = (
  base: string,
  generation: string,
  maxDimension: number
): string => `${base}/${generation}/${maxDimension}.${DERIVATIVE_EXTENSION}`;

/** The private key of the result of an original generation. */
export const resultKey = (base: string, generation: string): string =>
  `${base}/${generation}.json`;

export const RESULT_CONTENT_TYPE = "application/json";

/** Derivative keys never change content, so browsers may keep them. */
export const DERIVATIVE_CACHE_CONTROL = "public, max-age=31536000, immutable";

/** Results are private and the worker reads the stored object. */
export const RESULT_CACHE_CONTROL = "no-store";

export const serializeImageResult = (result: ImageResult): Buffer =>
  Buffer.from(`${JSON.stringify(result, null, 2)}\n`, "utf8");
