import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  decideProductImageUpload,
  imageDerivativeKey,
  IMAGE_RESULT_VERSION,
  imageResultKey,
  InvalidImageResultError,
  originalKeyBase,
  parseImageResult,
  productDerivativeKeyPrefix,
  ProductImageUploadStatus,
  publishedProductImages,
  type ImageResultUpload,
  type UploadVersion,
} from "../../../modules/product-media";

/**
 * The results that the image function writes (CMPE 48A task I3). The worker
 * tests read the same fixture, so a change of the result format fails here.
 */
const fixtures = JSON.parse(
  readFileSync(
    join(
      __dirname,
      ...Array(5).fill(".."),
      "functions",
      "fixtures",
      "images",
      "v1",
      "results.json"
    ),
    "utf8"
  )
) as {
  succeeded: Record<string, any>;
  failed: Record<string, any>;
};

const CATALOG = fixtures.succeeded.derivatives[0].bucket as string;

const uploadOf = (result: Record<string, any>): ImageResultUpload => ({
  id: result.original.upload_id,
  product_id: result.original.product_id,
  object_bucket: result.original.bucket,
  object_key: result.original.key,
  object_generation: result.original.generation,
});

const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8");

/** A deep copy of a fixture result after `change`. */
const variant = (
  result: Record<string, any>,
  change: (copy: Record<string, any>) => void
) => {
  const copy = structuredClone(result);
  change(copy);
  return encode(copy);
};

describe("the result keys", () => {
  const upload = uploadOf(fixtures.succeeded);

  it("selects the result and the derivatives of the stored original generation", () => {
    expect(imageResultKey(upload)).toBe(
      "products/prod_01JTESTPRODUCT000000000000/uploads/imgup_01M8PCAGMRMYPMJXC09YTAZQP1/1796062278272069.json"
    );
    expect(
      fixtures.succeeded.derivatives.map((derivative: { max_dimension: number }) =>
        imageDerivativeKey(upload, derivative.max_dimension)
      )
    ).toEqual(
      fixtures.succeeded.derivatives.map((derivative: { key: string }) => derivative.key)
    );
  });

  it("derives every key from the original key without its extension", () => {
    expect(originalKeyBase(fixtures.failed.original.key)).toBe(
      "products/prod_01JTESTPRODUCT000000000000/uploads/imgup_01M8PCAGMRMYPMJXC09YTAZQP2"
    );
    for (const key of [
      "products/prod_1/uploads/imgup_1.gif",
      "products/prod_1/uploads/imgup_1/1.json",
      "products/../uploads/imgup_1.jpg",
      "uploads/imgup_1.jpg",
    ]) {
      expect(() => originalKeyBase(key)).toThrow(
        "is not the key of a product image original"
      );
    }
  });

  it("puts every derivative of a product under one prefix", () => {
    for (const derivative of fixtures.succeeded.derivatives) {
      expect(
        derivative.key.startsWith(
          productDerivativeKeyPrefix(fixtures.succeeded.original.product_id)
        )
      ).toBe(true);
    }
  });
});

describe("parseImageResult", () => {
  it("accepts the succeeded result of the image function", () => {
    const result = parseImageResult(
      encode(fixtures.succeeded),
      uploadOf(fixtures.succeeded),
      CATALOG
    );
    expect(result).toEqual({
      status: "succeeded",
      small: fixtures.succeeded.derivatives[0],
      image: fixtures.succeeded.derivatives[1],
    });
  });

  it("accepts the failed result of the image function with its code and reason", () => {
    expect(
      parseImageResult(encode(fixtures.failed), uploadOf(fixtures.failed), CATALOG)
    ).toEqual({
      status: "failed",
      code: "DECODED_TOO_LARGE",
      reason: fixtures.failed.failure.reason,
    });
  });

  it("keeps the first 1,000 characters of a failure reason", () => {
    const result = parseImageResult(
      variant(fixtures.failed, (copy) => {
        copy.failure.reason = `INVALID_IMAGE: ${"x".repeat(2_000)}`;
      }),
      uploadOf(fixtures.failed),
      CATALOG
    );
    expect(result.status === "failed" && result.reason.length).toBe(1_000);
  });

  const succeeded = uploadOf(fixtures.succeeded);

  it.each([
    [
      "the result of another upload",
      { ...succeeded, id: "imgup_01M8PCAGMRMYPMJXC09YTAZQP9" },
      "original.upload_id",
    ],
    [
      "the result of another generation of the original",
      { ...succeeded, object_generation: "1796062278272070" },
      "original.generation",
    ],
    [
      "the result of another product",
      { ...succeeded, product_id: "prod_01JOTHERPRODUCT00000000000" },
      "original.product_id",
    ],
    [
      "the result of an original in another bucket",
      { ...succeeded, object_bucket: "other-originals" },
      "original.bucket",
    ],
  ])("refuses %s", (_name, upload, field) => {
    expect(() =>
      parseImageResult(encode(fixtures.succeeded), upload, CATALOG)
    ).toThrow(field);
  });

  it("refuses derivatives outside the configured catalog bucket", () => {
    expect(() =>
      parseImageResult(encode(fixtures.succeeded), succeeded, "other-catalog")
    ).toThrow("derivatives[320].bucket");
  });

  it.each<[string, (copy: Record<string, any>) => void, string]>([
    ["content that is not JSON", () => undefined, "not JSON"],
    ["another version", (copy) => (copy.version = IMAGE_RESULT_VERSION + 1), "version"],
    ["an unknown status", (copy) => (copy.status = "pending"), "status"],
    ["no original", (copy) => delete copy.original, "original must be an object"],
    ["one derivative", (copy) => copy.derivatives.pop(), "2 derivatives"],
    [
      "three derivatives",
      (copy) => copy.derivatives.push(copy.derivatives[1]),
      "2 derivatives",
    ],
    [
      "the derivatives in the other order",
      (copy) => copy.derivatives.reverse(),
      "derivatives[320].max_dimension",
    ],
    [
      "a derivative key of another generation",
      (copy) =>
        (copy.derivatives[1].key = copy.derivatives[1].key.replace(
          "1796062278272069",
          "1796062278272070"
        )),
      "derivatives[1024].key",
    ],
    [
      "a derivative that is not WebP",
      (copy) => (copy.derivatives[0].content_type = "image/png"),
      "derivatives[320].content_type",
    ],
    [
      "a thumbnail above its byte cap",
      (copy) => (copy.derivatives[0].size = 256 * 1024 + 1),
      "derivatives[320].size",
    ],
    [
      "an image wider than its box",
      (copy) => (copy.derivatives[1].width = 1025),
      "derivatives[1024].width",
    ],
    [
      "a derivative without a height",
      (copy) => delete copy.derivatives[0].height,
      "derivatives[320].height",
    ],
    [
      "a derivative generation that is not a number",
      (copy) => (copy.derivatives[0].generation = "latest"),
      "derivatives[320].generation",
    ],
    [
      "a derivative digest that is not MD5",
      (copy) => (copy.derivatives[1].md5_hash = "abc"),
      "derivatives[1024].md5_hash",
    ],
  ])("refuses a succeeded result with %s", (name, change, message) => {
    const content =
      name === "content that is not JSON"
        ? Buffer.from("{\"version\": 1", "utf8")
        : variant(fixtures.succeeded, change);
    let error: unknown;
    try {
      parseImageResult(content, succeeded, CATALOG);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(InvalidImageResultError);
    expect((error as Error).message).toContain(message);
  });

  it.each<[string, (copy: Record<string, any>) => void, string]>([
    ["no failure", (copy) => delete copy.failure, "failure must be an object"],
    ["a lower-case code", (copy) => (copy.failure.code = "too_large"), "failure.code"],
    ["an empty reason", (copy) => (copy.failure.reason = " "), "failure.reason"],
  ])("refuses a failed result with %s", (_name, change, message) => {
    expect(() =>
      parseImageResult(
        variant(fixtures.failed, change),
        uploadOf(fixtures.failed),
        CATALOG
      )
    ).toThrow(message);
  });
});

describe("decideProductImageUpload", () => {
  const upload = (
    version: number,
    status: UploadVersion["status"] = ProductImageUploadStatus.PENDING
  ): UploadVersion => ({
    id: `imgup_v${version}`,
    status,
    expected_media_version: version,
  });

  it("processes the upload with the highest version", () => {
    expect(decideProductImageUpload(upload(2), [])).toEqual({
      action: "process",
    });
    // Older uploads never block a newer one.
    expect(
      decideProductImageUpload(upload(2), [
        upload(1, ProductImageUploadStatus.UPLOADING),
      ])
    ).toEqual({ action: "process" });
  });

  it.each([
    ProductImageUploadStatus.PENDING,
    ProductImageUploadStatus.PUBLISHED,
    ProductImageUploadStatus.FAILED,
    ProductImageUploadStatus.SUPERSEDED,
  ])("supersedes an older upload when a newer upload is %s", (status) => {
    expect(decideProductImageUpload(upload(1), [upload(2, status)])).toEqual({
      action: "supersede",
      superseded_by: "imgup_v2",
    });
  });

  it("waits while every newer upload is still uploading", () => {
    expect(
      decideProductImageUpload(upload(1), [
        upload(2, ProductImageUploadStatus.UPLOADING),
        upload(3, ProductImageUploadStatus.UPLOADING),
      ])
    ).toEqual({ action: "defer", waiting_for: "imgup_v3" });
  });

  it("names the newest stored upload as the replacement", () => {
    expect(
      decideProductImageUpload(upload(1), [
        upload(2, ProductImageUploadStatus.PUBLISHED),
        upload(4, ProductImageUploadStatus.UPLOADING),
        upload(3, ProductImageUploadStatus.PENDING),
      ])
    ).toEqual({ action: "supersede", superseded_by: "imgup_v3" });
  });
});

describe("publishedProductImages", () => {
  const prefix =
    "http://127.0.0.1:4443/b2b-catalog/products/prod_1/uploads/";
  const derivative = (upload: string) =>
    `${prefix}${upload}/1796062278272069/1024.webp`;
  const seeded = [
    {
      id: "img_front",
      url: "https://medusa-public-images.s3.eu-west-1.amazonaws.com/shirt-front.png",
    },
    {
      id: "img_back",
      url: "https://medusa-public-images.s3.eu-west-1.amazonaws.com/shirt-back.png",
    },
  ];

  it("puts the first processed image before the seeded images and keeps their IDs", () => {
    expect(publishedProductImages(seeded, derivative("imgup_a"), prefix)).toEqual([
      { url: derivative("imgup_a") },
      ...seeded,
    ]);
  });

  it("replaces the image of an earlier upload and keeps the other images with their IDs", () => {
    const stock = {
      id: "img_stock",
      url: "http://127.0.0.1:4443/b2b-catalog/stock-uploads/file_1/photo.png",
    };
    expect(
      publishedProductImages(
        [{ id: "img_a", url: derivative("imgup_a") }, seeded[0], stock, seeded[1]],
        derivative("imgup_b"),
        prefix
      )
    ).toEqual([{ url: derivative("imgup_b") }, seeded[0], stock, seeded[1]]);
  });

  it("keeps every image and its ID when the same upload publishes again", () => {
    const published = [
      { id: "img_a", url: derivative("imgup_a") },
      ...seeded,
    ];
    expect(
      publishedProductImages(published, derivative("imgup_a"), prefix)
    ).toEqual(published);
  });

  it("keeps the derivatives of another product", () => {
    const other = {
      id: "img_other",
      url: "http://127.0.0.1:4443/b2b-catalog/products/prod_10/uploads/imgup_x/1/1024.webp",
    };
    expect(
      publishedProductImages([other], derivative("imgup_a"), prefix)
    ).toEqual([{ url: derivative("imgup_a") }, other]);
  });
});
