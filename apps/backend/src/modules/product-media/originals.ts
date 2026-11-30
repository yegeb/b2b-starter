import { Transform, type TransformCallback } from "node:stream";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * The originals of merchant product image uploads (CMPE 48A task I1).
 *
 * A merchant uploads one original to an existing product. The API checks
 * the file signature and the size while the bytes stream in, and writes the
 * original to the private originals bucket. The image function (I3) and the
 * worker (I4) identify an original by its object key and generation.
 */

/** The upload cap: 5 MiB. */
export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export const ProductImageType = {
  JPEG: "image/jpeg",
  PNG: "image/png",
} as const;

export type ProductImageType =
  (typeof ProductImageType)[keyof typeof ProductImageType];

export const PRODUCT_IMAGE_TYPES = Object.values(ProductImageType);

const EXTENSIONS: Record<ProductImageType, string> = {
  [ProductImageType.JPEG]: "jpg",
  [ProductImageType.PNG]: "png",
};

/**
 * The byte patterns of the WHATWG MIME Sniffing Standard, section 6.1
 * (https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern).
 */
const SIGNATURES: [ProductImageType, Buffer][] = [
  [ProductImageType.JPEG, Buffer.from([0xff, 0xd8, 0xff])],
  [
    ProductImageType.PNG,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ],
];

/** The bytes that the signature check reads before it decides. */
export const PRODUCT_IMAGE_SIGNATURE_BYTES = 8;

/**
 * The image type that the first bytes of a file show, or undefined. A file
 * shorter than `PRODUCT_IMAGE_SIGNATURE_BYTES` has no supported type.
 */
export const sniffProductImageType = (
  head: Buffer
): ProductImageType | undefined => {
  if (head.length < PRODUCT_IMAGE_SIGNATURE_BYTES) {
    return undefined;
  }
  return SIGNATURES.find(([, signature]) =>
    head.subarray(0, signature.length).equals(signature)
  )?.[0];
};

/**
 * The supported image type of a `Content-Type` header, or undefined. The
 * comparison ignores case and media type parameters.
 */
export const parseProductImageType = (
  header: string | undefined
): ProductImageType | undefined => {
  const type = header?.split(";")[0].trim().toLowerCase();
  return PRODUCT_IMAGE_TYPES.find((supported) => supported === type);
};

export const ProductImageRejectionReason = {
  EMPTY: "empty_file",
  TOO_LARGE: "file_too_large",
  UNSUPPORTED_TYPE: "unsupported_media_type",
  SIGNATURE_MISMATCH: "signature_mismatch",
} as const;

export type ProductImageRejectionReason =
  (typeof ProductImageRejectionReason)[keyof typeof ProductImageRejectionReason];

const REJECTION_STATUS: Record<ProductImageRejectionReason, number> = {
  [ProductImageRejectionReason.EMPTY]: 400,
  [ProductImageRejectionReason.TOO_LARGE]: 413,
  [ProductImageRejectionReason.UNSUPPORTED_TYPE]: 415,
  [ProductImageRejectionReason.SIGNATURE_MISMATCH]: 415,
};

/** A rejected original. `status` is the HTTP status of the response. */
export class ProductImageRejection extends MedusaError {
  readonly reason: ProductImageRejectionReason;
  readonly status: number;

  constructor(reason: ProductImageRejectionReason, message: string) {
    super(MedusaError.Types.INVALID_DATA, message);
    this.reason = reason;
    this.status = REJECTION_STATUS[reason];
  }
}

export const tooLarge = (maxBytes: number) =>
  new ProductImageRejection(
    ProductImageRejectionReason.TOO_LARGE,
    `The image is larger than the upload cap of ${maxBytes} bytes`
  );

export const unsupportedType = () =>
  new ProductImageRejection(
    ProductImageRejectionReason.UNSUPPORTED_TYPE,
    `Content-Type must be ${PRODUCT_IMAGE_TYPES.join(" or ")}`
  );

/**
 * Checks one original while it streams through:
 *
 * 1. It holds the first `PRODUCT_IMAGE_SIGNATURE_BYTES` bytes and sends
 *    nothing until the file signature matches the declared type.
 * 2. It counts every byte and fails as soon as the total exceeds `maxBytes`.
 *
 * `ready` resolves when the signature matches and rejects when the check
 * fails first. A failed check makes the stream fail with a
 * `ProductImageRejection`.
 */
export class ProductImageGuard extends Transform {
  readonly declaredType: ProductImageType;
  readonly maxBytes: number;
  /** Resolves when the signature matches the declared type. */
  readonly ready: Promise<void>;
  protected bytes_ = 0;
  protected head_: Buffer[] = [];
  protected headBytes_ = 0;
  protected checked_ = false;
  protected resolveReady_!: () => void;

  constructor(
    declaredType: ProductImageType,
    maxBytes: number = PRODUCT_IMAGE_MAX_BYTES
  ) {
    super();
    this.declaredType = declaredType;
    this.maxBytes = maxBytes;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady_ = resolve;
      const fail = (error: Error) => {
        if (!this.checked_) reject(error);
      };
      this.once("error", fail);
      this.once("close", () =>
        fail(
          new MedusaError(
            MedusaError.Types.UNEXPECTED_STATE,
            "The upload stopped before the image signature was checked"
          )
        )
      );
    });
    // The caller reads `ready`. A rejection that nobody awaits is expected
    // when the caller stops early.
    this.ready.catch(() => undefined);
  }

  /** The bytes received so far. */
  get bytes(): number {
    return this.bytes_;
  }

  _transform(chunk: Buffer, _encoding: string, callback: TransformCallback) {
    this.bytes_ += chunk.length;
    if (this.bytes_ > this.maxBytes) {
      callback(tooLarge(this.maxBytes));
      return;
    }
    if (this.checked_) {
      callback(null, chunk);
      return;
    }
    this.head_.push(chunk);
    this.headBytes_ += chunk.length;
    if (this.headBytes_ < PRODUCT_IMAGE_SIGNATURE_BYTES) {
      callback();
      return;
    }
    this.check_(callback);
  }

  _flush(callback: TransformCallback) {
    if (this.checked_) {
      callback();
      return;
    }
    this.check_(callback);
  }

  protected check_(callback: TransformCallback) {
    const head = Buffer.concat(this.head_);
    this.head_ = [];
    if (!head.length) {
      callback(
        new ProductImageRejection(
          ProductImageRejectionReason.EMPTY,
          "The request body is empty"
        )
      );
      return;
    }
    const sniffed = sniffProductImageType(head);
    if (sniffed !== this.declaredType) {
      callback(
        new ProductImageRejection(
          ProductImageRejectionReason.SIGNATURE_MISMATCH,
          sniffed
            ? `The file is ${sniffed}, but Content-Type is ${this.declaredType}`
            : `The file is not ${PRODUCT_IMAGE_TYPES.join(" or ")}`
        )
      );
      return;
    }
    this.checked_ = true;
    this.resolveReady_();
    callback(null, head);
  }
}

// Medusa IDs are a prefix, an underscore and a ULID.
const ID_SEGMENT = /^[A-Za-z0-9]+_[A-Za-z0-9]+$/;

const assertIdSegment = (name: string, value: string) => {
  if (!ID_SEGMENT.test(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} must be a Medusa ID to form an object key`
    );
  }
};

export type OriginalObjectKey = {
  product_id: string;
  upload_id: string;
  content_type: ProductImageType;
};

/**
 * The object key of an original:
 * `products/<product_id>/uploads/<upload_id>.<jpg|png>`.
 *
 * The key names the product and the upload, so the image function can key
 * its derivatives and results by original object and generation without a
 * database connection.
 */
export const originalObjectKey = ({
  product_id,
  upload_id,
  content_type,
}: OriginalObjectKey): string => {
  assertIdSegment("product_id", product_id);
  assertIdSegment("upload_id", upload_id);
  return `products/${product_id}/uploads/${upload_id}.${EXTENSIONS[content_type]}`;
};

const KEY_PATTERN =
  /^products\/([A-Za-z0-9]+_[A-Za-z0-9]+)\/uploads\/([A-Za-z0-9]+_[A-Za-z0-9]+)\.(jpg|png)$/;

/** The parts of an original object key, or undefined for another key. */
export const parseOriginalObjectKey = (
  key: string
): OriginalObjectKey | undefined => {
  const match = KEY_PATTERN.exec(key);
  if (!match) {
    return undefined;
  }
  const content_type = (
    Object.entries(EXTENSIONS) as [ProductImageType, string][]
  ).find(([, extension]) => extension === match[3])![0];
  return { product_id: match[1], upload_id: match[2], content_type };
};
