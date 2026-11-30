import sharp, { type Metadata, type OutputInfo } from "sharp";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_IMAGE_MAX_PIXELS,
  sniffProductImageType,
  type ProductImageType,
} from "./originals.ts";

/**
 * Validation and resizing of one product image original (CMPE 48A task I3).
 *
 * The checks run in this order, and the first failed check decides the
 * failure code:
 *
 * | Check                                                  | Failure code        |
 * | ------------------------------------------------------ | ------------------- |
 * | The file has content.                                  | `EMPTY_FILE`        |
 * | The file is at most 5 MiB.                             | `FILE_TOO_LARGE`    |
 * | The first bytes match the declared JPEG or PNG type.   | `SIGNATURE_MISMATCH`|
 * | The header decodes, and the decoder names that format. | `INVALID_IMAGE`     |
 * | Width times height is at most 16,000,000 pixels.       | `DECODED_TOO_LARGE` |
 * | All pixel data decodes without an error.               | `INVALID_IMAGE`     |
 * | Each derivative fits its box and its byte cap.         | `OUTPUT_TOO_LARGE`  |
 *
 * The header check reads only the header, so an oversized image is rejected
 * before its pixels are decoded. The decoder also gets the pixel cap, so it
 * stops as well if the header check is wrong.
 *
 * Each derivative is the image turned upright by its EXIF orientation and
 * scaled down to fit a square box of 320 or 1024 pixels. An image that fits
 * the box keeps its size: no derivative is larger than the original. The
 * output is lossy WebP with a lossless alpha channel and no metadata, so
 * EXIF data such as a location does not reach the public catalog. The
 * encoder settings are fixed, so the same input bytes give the same output
 * bytes with the same libvips build.
 */

export const ImageFailureCode = {
  /** The object type is not JPEG or PNG, or it disagrees with the key. */
  UNSUPPORTED_MEDIA_TYPE: "UNSUPPORTED_MEDIA_TYPE",
  EMPTY_FILE: "EMPTY_FILE",
  FILE_TOO_LARGE: "FILE_TOO_LARGE",
  SIGNATURE_MISMATCH: "SIGNATURE_MISMATCH",
  DECODED_TOO_LARGE: "DECODED_TOO_LARGE",
  INVALID_IMAGE: "INVALID_IMAGE",
  OUTPUT_TOO_LARGE: "OUTPUT_TOO_LARGE",
} as const;

export type ImageFailureCode =
  (typeof ImageFailureCode)[keyof typeof ImageFailureCode];

/** A file that no retry can convert. */
export class ImageRejection extends Error {
  readonly code: ImageFailureCode;

  constructor(code: ImageFailureCode, message: string) {
    super(message);
    this.name = "ImageRejection";
    this.code = code;
  }
}

/** The output type of every derivative. */
export const DERIVATIVE_CONTENT_TYPE = "image/webp";
export const DERIVATIVE_EXTENSION = "webp";

export type DerivativeLimit = {
  /** The side of the square box that the derivative fits. */
  maxDimension: number;
  /** The largest accepted derivative in bytes. */
  maxBytes: number;
};

export type ImageLimits = {
  maxBytes: number;
  maxPixels: number;
  derivatives: readonly DerivativeLimit[];
};

/**
 * The limits of the I2 to I4 contract. The byte caps are above the output of
 * the worst content, RGBA random noise: a 2000 x 2000 pixel noise PNG gives
 * about 100 KB at 320 pixels and 1.5 MB at 1024 pixels with these settings.
 * Such a PNG is larger than 5 MiB, so no accepted original gives more.
 */
export const PRODUCT_IMAGE_LIMITS: ImageLimits = {
  maxBytes: PRODUCT_IMAGE_MAX_BYTES,
  maxPixels: PRODUCT_IMAGE_MAX_PIXELS,
  derivatives: [
    { maxDimension: 320, maxBytes: 256 * 1024 },
    { maxDimension: 1024, maxBytes: 2 * 1024 * 1024 },
  ],
};

/** Fixed encoder settings. A change gives new bytes for the same input. */
export const WEBP_OPTIONS = {
  quality: 82,
  alphaQuality: 100,
  effort: 4,
} as const;

/** The decoder stops at truncated data and at errors, not at warnings. */
const FAIL_ON = "error";

const SHARP_FORMATS: Record<ProductImageType, string> = {
  "image/jpeg": "jpeg",
  "image/png": "png",
};

export type Derivative = {
  maxDimension: number;
  contentType: typeof DERIVATIVE_CONTENT_TYPE;
  data: Buffer;
  width: number;
  height: number;
};

export type ConvertedImage = {
  /** The decoded size of the original, before the EXIF orientation. */
  width: number;
  height: number;
  /** One derivative for each limit, in the order of the limits. */
  derivatives: Derivative[];
};

// No cached operations: each image is decoded once for each derivative.
sharp.cache(false);

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * The libvips errors of the instance, not of the input: an allocation that
 * fails (`vips_tracked`, `vips_malloc`, `ENOMEM`), a thread that does not
 * start (`vips_g_thread_new`) and a failed memory map. The JPEG and PNG
 * decoders report their own failed allocations as "Insufficient memory".
 */
const RESOURCE_ERROR =
  /out of memory|insufficient memory|cannot allocate memory|unable to allocate|unable to create thread|unable to mmap/i;

/**
 * An `INVALID_IMAGE` rejection for a decoder error, or the error itself when
 * the instance ran out of a resource. Such an error is not a property of the
 * bytes, so the function retries it.
 */
const decodeFailure = (error: unknown) =>
  RESOURCE_ERROR.test(errorText(error))
    ? error
    : new ImageRejection(
        ImageFailureCode.INVALID_IMAGE,
        `the image does not decode: ${errorText(error)}`
      );

/**
 * Validates `data` as `declaredType` and returns one WebP derivative for
 * each limit. Throws `ImageRejection` when the file fails a check, and the
 * decoder error when the instance runs out of memory or threads.
 */
export const convertProductImage = async (
  data: Buffer,
  declaredType: ProductImageType,
  limits: ImageLimits = PRODUCT_IMAGE_LIMITS
): Promise<ConvertedImage> => {
  if (!data.length) {
    throw new ImageRejection(ImageFailureCode.EMPTY_FILE, "the file is empty");
  }
  if (data.length > limits.maxBytes) {
    throw new ImageRejection(
      ImageFailureCode.FILE_TOO_LARGE,
      `the file has ${data.length} bytes. The limit is ${limits.maxBytes} bytes.`
    );
  }
  const sniffed = sniffProductImageType(data);
  if (sniffed !== declaredType) {
    throw new ImageRejection(
      ImageFailureCode.SIGNATURE_MISMATCH,
      sniffed
        ? `the file is ${sniffed}, but its type is ${declaredType}`
        : `the file is not ${declaredType}`
    );
  }

  // The header only: no pixel is decoded yet.
  let header: Metadata;
  try {
    header = await sharp(data, { limitInputPixels: false, failOn: FAIL_ON }).metadata();
  } catch (error) {
    throw decodeFailure(error);
  }
  if (header.format !== SHARP_FORMATS[declaredType]) {
    throw new ImageRejection(
      ImageFailureCode.INVALID_IMAGE,
      `the decoder reads ${String(header.format)}, not ${declaredType}`
    );
  }
  const { width, height } = header;
  if (!(width > 0) || !(height > 0)) {
    throw new ImageRejection(
      ImageFailureCode.INVALID_IMAGE,
      "the image has no dimensions"
    );
  }
  if (width * height > limits.maxPixels) {
    throw new ImageRejection(
      ImageFailureCode.DECODED_TOO_LARGE,
      `the image has ${width} x ${height} pixels. The limit is ${limits.maxPixels} pixels.`
    );
  }
  // An EXIF orientation of 5 to 8 turns the image by 90 degrees.
  const upright =
    (header.orientation ?? 1) >= 5
      ? { width: height, height: width }
      : { width, height };

  const derivatives: Derivative[] = [];
  for (const limit of limits.derivatives) {
    let output: { data: Buffer; info: OutputInfo };
    try {
      output = await sharp(data, {
        limitInputPixels: limits.maxPixels,
        failOn: FAIL_ON,
        autoOrient: true,
      })
        .resize({
          width: limit.maxDimension,
          height: limit.maxDimension,
          fit: "inside",
          withoutEnlargement: true,
        })
        .webp(WEBP_OPTIONS)
        .toBuffer({ resolveWithObject: true });
    } catch (error) {
      throw decodeFailure(error);
    }
    const { info } = output;
    if (
      info.format !== "webp" ||
      info.width > Math.min(limit.maxDimension, upright.width) ||
      info.height > Math.min(limit.maxDimension, upright.height) ||
      info.width < 1 ||
      info.height < 1
    ) {
      throw new ImageRejection(
        ImageFailureCode.OUTPUT_TOO_LARGE,
        `the ${limit.maxDimension} px derivative is ${info.width} x ${info.height} ${info.format}`
      );
    }
    if (output.data.length > limit.maxBytes) {
      throw new ImageRejection(
        ImageFailureCode.OUTPUT_TOO_LARGE,
        `the ${limit.maxDimension} px derivative has ${output.data.length} bytes. The limit is ${limit.maxBytes} bytes.`
      );
    }
    derivatives.push({
      maxDimension: limit.maxDimension,
      contentType: DERIVATIVE_CONTENT_TYPE,
      data: output.data,
      width: info.width,
      height: info.height,
    });
  }
  return { width, height, derivatives };
};
