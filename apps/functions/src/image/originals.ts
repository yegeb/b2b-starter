/**
 * The originals of merchant product image uploads, as the image function
 * reads them (CMPE 48A task I3).
 *
 * The API (task I1, `apps/backend/src/modules/product-media/originals.ts`)
 * writes each original once to the private originals bucket, at
 * `products/<product_id>/uploads/<upload_id>.<jpg|png>`, with the custom
 * metadata `upload_id`, `product_id` and `expected_media_version`. The key
 * names the product and the upload, so the function keys its derivatives and
 * its result by original object and generation without a database
 * connection. Both test suites check the key layout with
 * `fixtures/images/v1/originals.json`.
 */

/** The upload cap of the API: 5 MiB. */
export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** The decoded cap: 16 megapixels (width times height). */
export const PRODUCT_IMAGE_MAX_PIXELS = 16_000_000;

export const ProductImageType = {
  JPEG: "image/jpeg",
  PNG: "image/png",
} as const;

export type ProductImageType =
  (typeof ProductImageType)[keyof typeof ProductImageType];

export const PRODUCT_IMAGE_TYPES: readonly ProductImageType[] =
  Object.values(ProductImageType);

const EXTENSION_TYPES: Record<string, ProductImageType> = {
  jpg: ProductImageType.JPEG,
  png: ProductImageType.PNG,
};

/**
 * The byte patterns of the WHATWG MIME Sniffing Standard, section 6.1
 * (https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern), as
 * the API checks them.
 */
const SIGNATURES: [ProductImageType, Buffer][] = [
  [ProductImageType.JPEG, Buffer.from([0xff, 0xd8, 0xff])],
  [
    ProductImageType.PNG,
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  ],
];

/** The bytes that the signature check reads. */
export const PRODUCT_IMAGE_SIGNATURE_BYTES = 8;

/** The image type that the first bytes of a file show, or undefined. */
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
 * The supported image type of a `Content-Type` value, or undefined. The
 * comparison ignores case and media type parameters.
 */
export const parseProductImageType = (
  value: string | undefined
): ProductImageType | undefined => {
  const type = value?.split(";")[0]?.trim().toLowerCase();
  return PRODUCT_IMAGE_TYPES.find((supported) => supported === type);
};

/** The parts of an original object key. */
export type OriginalKey = {
  product_id: string;
  upload_id: string;
  /** The type that the key extension names. */
  content_type: ProductImageType;
  /** `products/<product_id>/uploads/<upload_id>`: the key without its extension. */
  base: string;
};

// Medusa IDs are a prefix, an underscore and a ULID.
const ID = "[A-Za-z0-9]+_[A-Za-z0-9]+";
const ORIGINAL_KEY = new RegExp(
  `^products/(${ID})/uploads/(${ID})\\.(jpg|png)$`
);

/**
 * The parts of `products/<product_id>/uploads/<upload_id>.<jpg|png>`, or
 * undefined for any other key.
 */
export const parseOriginalKey = (key: string): OriginalKey | undefined => {
  const match = ORIGINAL_KEY.exec(key);
  if (!match) {
    return undefined;
  }
  const [, productId, uploadId, extension] = match as unknown as [
    string,
    string,
    string,
    string,
  ];
  return {
    product_id: productId,
    upload_id: uploadId,
    content_type: EXTENSION_TYPES[extension]!,
    base: `products/${productId}/uploads/${uploadId}`,
  };
};
