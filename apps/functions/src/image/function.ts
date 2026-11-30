import { createHash } from "node:crypto";
import { reasonOf, safeCode } from "../shared/redact.ts";
import {
  ObjectExistsError,
  ObjectNotFoundError,
  ObjectTooLargeError,
  type ObjectStore,
  type StoredObject,
} from "../shared/cloud-storage.ts";
import {
  decodeStorageCloudEvent,
  type StorageObjectEvent,
} from "../shared/storage-event.ts";
import type { LogSeverity } from "../shared/trigger.ts";
import {
  convertProductImage,
  ImageFailureCode,
  ImageRejection,
  PRODUCT_IMAGE_LIMITS,
  type Derivative,
  type ImageLimits,
} from "./convert.ts";
import { parseOriginalKey, type OriginalKey } from "./originals.ts";
import {
  DERIVATIVE_CACHE_CONTROL,
  derivativeKey,
  IMAGE_RESULT_VERSION,
  ImageResultStatus,
  RESULT_CACHE_CONTROL,
  RESULT_CONTENT_TYPE,
  resultKey,
  serializeImageResult,
  type FailedImageResult,
  type ImageResult,
  type ResultDerivative,
  type ResultOriginal,
} from "./result.ts";

/**
 * The image function (CMPE 48A task I3). A Cloud Storage trigger on the
 * private originals bucket calls it once for each finalized object
 * generation, and it can call it again for the same generation.
 *
 * Outcomes of one event:
 *
 * | Outcome     | When                                                         | Effect                         |
 * | ----------- | ------------------------------------------------------------ | ------------------------------ |
 * | `succeeded` | The original converts.                                       | Two derivatives, then a result |
 * | `failed`    | The original fails a check, or its generation is gone.       | A failed result only           |
 * | `duplicate` | A result of the generation exists.                           | None                           |
 * | `ignored`   | The event is not an original of this bucket.                 | None, logged                   |
 * | retry       | A Cloud Storage request fails, or the decoder runs out of    | Throws, so the event returns   |
 * |             | memory or threads.                                           |                                |
 *
 * Each outcome except retry acknowledges the event. A replay of a generation
 * finds its result and writes nothing. A replay after a partial write, for
 * example after the first derivative, converts the same bytes again with the
 * same encoder and finds the same derivative: the write of an existing key
 * keeps the stored object when its MD5 digest is the expected one, or when
 * its metadata names this generation (an earlier attempt with another libvips
 * build). The function never replaces an object, so a public derivative never
 * changes.
 *
 * The age bound ends the retries of one event. Eventarc retries a failed
 * event for up to 24 hours, so an event older than the bound gets a failed
 * result with `EXPIRED` and no further retry. A retry can still fail before
 * the bound, so the worker (I4) must also handle an upload without a result.
 */

/** Below the 24-hour Eventarc retry window, as in the Pub/Sub trigger. */
export const DEFAULT_MAX_IMAGE_EVENT_AGE_MS = 23 * 60 * 60 * 1000;

export const ImageEventFailureCode = {
  ...ImageFailureCode,
  /** The event generation of the original no longer exists. */
  ORIGINAL_NOT_FOUND: "ORIGINAL_NOT_FOUND",
  /** The custom metadata names another product or upload than the key. */
  METADATA_MISMATCH: "METADATA_MISMATCH",
  /** The event is older than the age bound. */
  EXPIRED: "EXPIRED",
  /** A derivative key holds an object that this generation did not write. */
  DERIVATIVE_CONFLICT: "DERIVATIVE_CONFLICT",
} as const;

export type ImageOutcome =
  | { outcome: "succeeded"; result: ImageResult; resultKey: string }
  | { outcome: "failed"; result: FailedImageResult; resultKey: string }
  | { outcome: "duplicate"; resultKey: string }
  | { outcome: "ignored"; code: string; reason: string };

/** One structured log line. Cloud Logging reads `severity` and `message`. */
export type ImageLogEntry = {
  severity: LogSeverity;
  message: string;
  function: string;
  /** The outcome of the event. A warning during the handling has none. */
  outcome?: "succeeded" | "failed" | "duplicate" | "ignored" | "retry";
  event_id?: string;
  bucket?: string;
  key?: string;
  generation?: string;
  product_id?: string;
  upload_id?: string;
  code?: string;
  reason?: string;
  terminal?: boolean;
  bytes?: number;
  age_ms?: number;
};

export type ImageLogger = (entry: ImageLogEntry) => void;

/** Writes one JSON line per entry to stdout. */
export const imageJsonLineLogger: ImageLogger = (entry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

export type ImageFunctionOptions = {
  /** The function name in logs. */
  name: string;
  /** The private bucket of the originals: the trigger bucket. */
  originals: ObjectStore;
  /** The public bucket of the derivatives. */
  catalog: ObjectStore;
  /** The private bucket of the results. */
  results: ObjectStore;
  limits?: ImageLimits;
  logger?: ImageLogger;
  maxEventAgeMs?: number;
  now?: () => number;
};

/** The error that the function throws to get a redelivery. */
export class RetryableImageError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "RetryableImageError";
    this.reason = reason;
  }
}

export type ImageFunction = {
  /** Handles one event. A throw asks for a redelivery. */
  handle(cloudEvent: unknown): Promise<ImageOutcome>;
  /** The function to register with `functions.cloudEvent`. */
  cloudEventFunction(cloudEvent: unknown): Promise<void>;
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** A failure that ends the processing of one generation with a result. */
class TerminalFailure extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export const createImageFunction = (
  options: ImageFunctionOptions
): ImageFunction => {
  const log = options.logger ?? imageJsonLineLogger;
  const now = options.now ?? Date.now;
  const limits = options.limits ?? PRODUCT_IMAGE_LIMITS;
  const limitOf = (maxDimension: number): number =>
    limits.derivatives.find((limit) => limit.maxDimension === maxDimension)!.maxBytes;
  const maxEventAgeMs = options.maxEventAgeMs ?? DEFAULT_MAX_IMAGE_EVENT_AGE_MS;
  if (!Number.isSafeInteger(maxEventAgeMs) || maxEventAgeMs < 1) {
    throw new RangeError("maxEventAgeMs must be a positive integer");
  }
  const { originals, catalog, results } = options;

  type Fields = Omit<ImageLogEntry, "severity" | "message" | "function" | "outcome">;

  const retry = (fields: Fields, code: string, error: unknown): never => {
    const reason = reasonOf(safeCode(code, "STORAGE_ERROR"), errorText(error));
    log({
      severity: "WARNING",
      message: "Image event failed and will be retried",
      function: options.name,
      outcome: "retry",
      terminal: false,
      ...fields,
      reason,
    });
    throw new RetryableImageError(reason);
  };

  const ignore = (fields: Fields, code: string, detail: string): ImageOutcome => {
    const reason = reasonOf(code, detail);
    log({
      severity: "WARNING",
      message: "Image event ignored without effect",
      function: options.name,
      outcome: "ignored",
      terminal: true,
      ...fields,
      code,
      reason,
    });
    return { outcome: "ignored", code, reason };
  };

  /**
   * Creates `key` with `data`, or keeps the stored object of an earlier
   * attempt at the same original generation.
   *
   * The same bytes are the usual case: a replay after a partial write
   * encodes the same input with the same settings. Other bytes with the
   * metadata of this generation come from an earlier attempt with another
   * libvips build, for example before a redeployment. The function keeps
   * that object, because a public derivative never changes, and logs a
   * warning. Any other stored object is a conflict.
   */
  const createOrKeep = async (
    store: ObjectStore,
    key: string,
    data: Buffer,
    contentType: string,
    cacheControl: string,
    metadata: Record<string, string>,
    maxBytes: number,
    fields: Fields
  ): Promise<StoredObject> => {
    try {
      return await store.createObject(key, data, {
        contentType,
        cacheControl,
        metadata,
      });
    } catch (error) {
      if (!(error instanceof ObjectExistsError)) {
        throw error;
      }
    }
    const stored = await store.getObject(key);
    if (stored && stored.md5Hash === md5Base64(data) && stored.size === data.length) {
      return stored;
    }
    const earlierAttempt =
      stored !== undefined &&
      stored.contentType === contentType &&
      stored.size > 0 &&
      stored.size <= maxBytes &&
      Object.entries(metadata).every(([name, value]) => stored.metadata[name] === value);
    if (!earlierAttempt) {
      throw new TerminalFailure(
        ImageEventFailureCode.DERIVATIVE_CONFLICT,
        `gs://${store.name}/${key} holds an object of another original`
      );
    }
    log({
      severity: "WARNING",
      message: "Kept a derivative of an earlier attempt with other bytes",
      function: options.name,
      ...fields,
      code: "DERIVATIVE_KEPT",
      reason: reasonOf(
        "DERIVATIVE_KEPT",
        `gs://${store.name}/${key} has ${stored.size} bytes. This attempt encoded ${data.length} bytes.`
      ),
    });
    return stored;
  };

  const handle = async (cloudEvent: unknown): Promise<ImageOutcome> => {
    const decoded = decodeStorageCloudEvent(cloudEvent);
    if (!decoded.ok) {
      return ignore(
        decoded.eventId ? { event_id: decoded.eventId } : {},
        decoded.code,
        decoded.detail
      );
    }
    const event: StorageObjectEvent = decoded.event;
    const ageMs = event.time
      ? Math.max(0, now() - event.time.getTime())
      : undefined;
    const fields: Fields = {
      ...(event.eventId ? { event_id: event.eventId } : {}),
      bucket: event.bucket,
      key: event.key,
      generation: event.generation,
      bytes: event.size,
      ...(ageMs === undefined ? {} : { age_ms: ageMs }),
    };
    if (event.bucket !== originals.name) {
      return ignore(
        fields,
        "UNEXPECTED_BUCKET",
        `the object is not in the originals bucket ${originals.name}`
      );
    }
    const original = parseOriginalKey(event.key);
    if (!original) {
      return ignore(
        fields,
        "NOT_AN_ORIGINAL",
        "the key is not products/<product_id>/uploads/<upload_id>.<jpg|png>"
      );
    }
    const known: Fields = {
      ...fields,
      product_id: original.product_id,
      upload_id: original.upload_id,
    };
    const key = resultKey(original.base, event.generation);

    let existing: StoredObject | undefined;
    try {
      existing = await results.getObject(key);
    } catch (error) {
      return retry(known, "RESULT_READ_ERROR", error);
    }
    if (existing) {
      log({
        severity: "INFO",
        message: "Duplicate image event acknowledged without effect",
        function: options.name,
        outcome: "duplicate",
        ...known,
      });
      return { outcome: "duplicate", resultKey: key };
    }

    const resultOriginal: ResultOriginal = {
      bucket: event.bucket,
      key: event.key,
      generation: event.generation,
      product_id: original.product_id,
      upload_id: original.upload_id,
      ...(event.contentType ? { content_type: event.contentType } : {}),
      size: event.size,
    };

    const writeResult = async (
      result: ImageResult
    ): Promise<ImageOutcome> => {
      try {
        await results.createObject(key, serializeImageResult(result), {
          contentType: RESULT_CONTENT_TYPE,
          cacheControl: RESULT_CACHE_CONTROL,
          metadata: {
            status: result.status,
            product_id: original.product_id,
            upload_id: original.upload_id,
            original_generation: event.generation,
          },
        });
      } catch (error) {
        if (error instanceof ObjectExistsError) {
          // Another delivery of the generation wrote its result first.
          log({
            severity: "INFO",
            message: "Duplicate image event acknowledged without effect",
            function: options.name,
            outcome: "duplicate",
            ...known,
          });
          return { outcome: "duplicate", resultKey: key };
        }
        return retry(known, "RESULT_WRITE_ERROR", error);
      }
      if (result.status === ImageResultStatus.SUCCEEDED) {
        log({
          severity: "INFO",
          message: "Image converted",
          function: options.name,
          outcome: "succeeded",
          ...known,
        });
        return { outcome: "succeeded", result, resultKey: key };
      }
      log({
        severity: "ERROR",
        message: "Image rejected without a catalog image",
        function: options.name,
        outcome: "failed",
        terminal: true,
        ...known,
        code: result.failure.code,
        reason: result.failure.reason,
      });
      return { outcome: "failed", result, resultKey: key };
    };

    const fail = (code: string, detail: string): Promise<ImageOutcome> =>
      writeResult({
        version: IMAGE_RESULT_VERSION,
        status: ImageResultStatus.FAILED,
        original: resultOriginal,
        failure: { code, reason: reasonOf(code, detail) },
        ...(event.eventId ? { event_id: event.eventId } : {}),
        processed_at: new Date(now()).toISOString(),
      });

    if (ageMs !== undefined && ageMs > maxEventAgeMs) {
      return fail(
        ImageEventFailureCode.EXPIRED,
        `the event is ${ageMs} ms old. The bound is ${maxEventAgeMs} ms.`
      );
    }
    const mismatch = metadataMismatch(event.metadata, original);
    if (mismatch) {
      return fail(ImageEventFailureCode.METADATA_MISMATCH, mismatch);
    }
    if (event.contentType !== original.content_type) {
      return fail(
        ImageEventFailureCode.UNSUPPORTED_MEDIA_TYPE,
        `the object type is ${event.contentType ?? "missing"}, but the key names ${original.content_type}`
      );
    }
    if (event.size > limits.maxBytes) {
      return fail(
        ImageEventFailureCode.FILE_TOO_LARGE,
        `the file has ${event.size} bytes. The limit is ${limits.maxBytes} bytes.`
      );
    }

    let data: Buffer;
    try {
      data = await originals.readObject(event.key, event.generation, limits.maxBytes);
    } catch (error) {
      if (error instanceof ObjectNotFoundError) {
        return fail(
          ImageEventFailureCode.ORIGINAL_NOT_FOUND,
          "the generation of the original no longer exists"
        );
      }
      if (error instanceof ObjectTooLargeError) {
        return fail(
          ImageEventFailureCode.FILE_TOO_LARGE,
          `the file has more than ${limits.maxBytes} bytes`
        );
      }
      return retry(known, "ORIGINAL_READ_ERROR", error);
    }

    let converted: Awaited<ReturnType<typeof convertProductImage>>;
    try {
      converted = await convertProductImage(data, original.content_type, limits);
    } catch (error) {
      if (error instanceof ImageRejection) {
        return fail(error.code, error.message);
      }
      // The decoder ran out of memory or threads.
      return retry(known, "CONVERSION_ERROR", error);
    }

    const derivatives: ResultDerivative[] = [];
    try {
      for (const derivative of converted.derivatives) {
        derivatives.push(
          await writeDerivative(original, event.generation, derivative, known)
        );
      }
    } catch (error) {
      if (error instanceof TerminalFailure) {
        return fail(error.code, error.message);
      }
      return retry(known, "DERIVATIVE_WRITE_ERROR", error);
    }

    return writeResult({
      version: IMAGE_RESULT_VERSION,
      status: ImageResultStatus.SUCCEEDED,
      original: {
        ...resultOriginal,
        width: converted.width,
        height: converted.height,
      },
      derivatives,
      ...(event.eventId ? { event_id: event.eventId } : {}),
      processed_at: new Date(now()).toISOString(),
    });
  };

  const writeDerivative = async (
    original: OriginalKey,
    generation: string,
    derivative: Derivative,
    fields: Fields
  ): Promise<ResultDerivative> => {
    const key = derivativeKey(original.base, generation, derivative.maxDimension);
    const stored = await createOrKeep(
      catalog,
      key,
      derivative.data,
      derivative.contentType,
      DERIVATIVE_CACHE_CONTROL,
      {
        product_id: original.product_id,
        upload_id: original.upload_id,
        original_generation: generation,
      },
      limitOf(derivative.maxDimension),
      fields
    );
    return {
      max_dimension: derivative.maxDimension,
      bucket: stored.bucket,
      key: stored.key,
      generation: stored.generation,
      content_type: derivative.contentType,
      size: stored.size,
      width: derivative.width,
      height: derivative.height,
      md5_hash: stored.md5Hash,
    };
  };

  return {
    handle,
    async cloudEventFunction(cloudEvent: unknown) {
      await handle(cloudEvent);
    },
  };
};

const md5Base64 = (data: Buffer) => createHash("md5").update(data).digest("base64");

/**
 * A description of the first custom metadata value that names another
 * product or upload than the key, or undefined. The API writes both values.
 */
const metadataMismatch = (
  metadata: Record<string, string>,
  original: OriginalKey
): string | undefined => {
  for (const name of ["product_id", "upload_id"] as const) {
    if (metadata[name] !== original[name]) {
      return `the metadata ${name} does not match the key`;
    }
  }
  return undefined;
};
