import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  originalObjectKey,
  parseProductImageType,
  PRODUCT_IMAGE_MAX_BYTES,
  ProductImageGuard,
  ProductImageRejection,
  ProductImageType,
  sniffProductImageType,
} from "../../../modules/product-media";

const JPEG_HEAD = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46,
]);
const PNG_HEAD = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const GIF_HEAD = Buffer.from("GIF89a\x01\x00\x01\x00", "latin1");

const file = (head: Buffer, size: number) =>
  Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x20)]);

/** Sends `data` in chunks of `chunkSize` through a guard and collects it. */
const runGuard = async (
  data: Buffer,
  declared: ProductImageType,
  options: { chunkSize?: number; maxBytes?: number } = {}
) => {
  const { chunkSize = 64 * 1024, maxBytes = PRODUCT_IMAGE_MAX_BYTES } = options;
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < data.length; offset += chunkSize) {
    chunks.push(data.subarray(offset, offset + chunkSize));
  }
  const guard = new ProductImageGuard(declared, maxBytes);
  const received: Buffer[] = [];
  const sink = new Writable({
    write(chunk, _encoding, callback) {
      received.push(chunk);
      callback();
    },
  });
  const outcome = await pipeline(Readable.from(chunks), guard, sink).then(
    () => undefined,
    (error: Error) => error
  );
  const ready = await guard.ready.then(
    () => "ready",
    (error: Error) => error
  );
  return { outcome, ready, received: Buffer.concat(received), guard };
};

describe("sniffProductImageType", () => {
  it("reads the JPEG and PNG signatures", () => {
    expect(sniffProductImageType(JPEG_HEAD)).toBe("image/jpeg");
    expect(sniffProductImageType(PNG_HEAD)).toBe("image/png");
  });

  it("rejects other signatures and files shorter than 8 bytes", () => {
    expect(sniffProductImageType(GIF_HEAD)).toBeUndefined();
    expect(sniffProductImageType(Buffer.from("<svg xmlns="))).toBeUndefined();
    expect(sniffProductImageType(JPEG_HEAD.subarray(0, 7))).toBeUndefined();
    expect(sniffProductImageType(Buffer.alloc(0))).toBeUndefined();
  });
});

describe("parseProductImageType", () => {
  it("ignores case and parameters", () => {
    expect(parseProductImageType("IMAGE/JPEG; charset=binary")).toBe(
      "image/jpeg"
    );
    expect(parseProductImageType(" image/png ")).toBe("image/png");
  });

  it.each([
    undefined,
    "",
    "image/jpg",
    "image/gif",
    "image/webp",
    "application/octet-stream",
    "multipart/form-data; boundary=x",
  ])("rejects %s", (header) => {
    expect(parseProductImageType(header)).toBeUndefined();
  });
});

describe("ProductImageGuard", () => {
  it("passes a JPEG through unchanged, also when the signature spans chunks", async () => {
    const data = file(JPEG_HEAD, 4096);
    for (const chunkSize of [1, 3, 7, 8, 4096]) {
      const { outcome, ready, received, guard } = await runGuard(
        data,
        ProductImageType.JPEG,
        { chunkSize }
      );
      expect(outcome).toBeUndefined();
      expect(ready).toBe("ready");
      expect(received.equals(data)).toBe(true);
      expect(guard.bytes).toBe(data.length);
    }
  });

  it("accepts a file of exactly the cap", async () => {
    const data = file(PNG_HEAD, PRODUCT_IMAGE_MAX_BYTES);
    const { outcome, received } = await runGuard(data, ProductImageType.PNG);
    expect(outcome).toBeUndefined();
    expect(received.length).toBe(PRODUCT_IMAGE_MAX_BYTES);
  });

  it("fails at one byte over the cap and stops passing bytes", async () => {
    const data = file(JPEG_HEAD, PRODUCT_IMAGE_MAX_BYTES + 1);
    const { outcome, ready, received } = await runGuard(
      data,
      ProductImageType.JPEG
    );
    expect(ready).toBe("ready");
    expect(outcome).toBeInstanceOf(ProductImageRejection);
    expect(outcome).toMatchObject({ reason: "file_too_large", status: 413 });
    expect(received.length).toBeLessThanOrEqual(PRODUCT_IMAGE_MAX_BYTES);
  });

  it("fails over the cap before the signature check when the first chunk is too large", async () => {
    const data = file(JPEG_HEAD, 101);
    const { outcome, ready, received } = await runGuard(
      data,
      ProductImageType.JPEG,
      { maxBytes: 100 }
    );
    expect(ready).toMatchObject({ reason: "file_too_large" });
    expect(outcome).toMatchObject({ reason: "file_too_large", status: 413 });
    expect(received.length).toBe(0);
  });

  it("rejects a GIF that declares JPEG and passes no byte", async () => {
    const { outcome, ready, received } = await runGuard(
      file(GIF_HEAD, 2048),
      ProductImageType.JPEG,
      { chunkSize: 4 }
    );
    expect(outcome).toMatchObject({
      reason: "signature_mismatch",
      status: 415,
      message: "The file is not image/jpeg or image/png",
    });
    expect(ready).toBe(outcome);
    expect(received.length).toBe(0);
  });

  it("rejects a PNG that declares JPEG", async () => {
    const { outcome } = await runGuard(
      file(PNG_HEAD, 2048),
      ProductImageType.JPEG
    );
    expect(outcome).toMatchObject({
      reason: "signature_mismatch",
      status: 415,
      message: "The file is image/png, but Content-Type is image/jpeg",
    });
  });

  it("rejects an empty body and a body shorter than the signature", async () => {
    const empty = await runGuard(Buffer.alloc(0), ProductImageType.JPEG);
    expect(empty.outcome).toMatchObject({ reason: "empty_file", status: 400 });
    const short = await runGuard(
      JPEG_HEAD.subarray(0, 5),
      ProductImageType.JPEG
    );
    expect(short.outcome).toMatchObject({
      reason: "signature_mismatch",
      status: 415,
    });
    expect(short.received.length).toBe(0);
  });

  it("rejects ready when the stream stops before the check", async () => {
    const guard = new ProductImageGuard(ProductImageType.JPEG);
    guard.write(JPEG_HEAD.subarray(0, 4));
    guard.destroy();
    await expect(guard.ready).rejects.toThrow(
      "The upload stopped before the image signature was checked"
    );
  });
});

describe("originalObjectKey", () => {
  // The image function (I3) parses the same keys in apps/functions.
  const shared = JSON.parse(
    readFileSync(
      join(__dirname, "..", "..", "..", "..", "..", "functions", "fixtures", "images", "v1", "originals.json"),
      "utf8"
    )
  ) as {
    accepted: {
      product_id: string;
      upload_id: string;
      content_type: ProductImageType;
      key: string;
    }[];
  };

  it.each(shared.accepted)(
    "writes the key $key that the image function reads",
    ({ key, ...parts }) => {
      expect(
        originalObjectKey({
          product_id: parts.product_id,
          upload_id: parts.upload_id,
          content_type: parts.content_type,
        })
      ).toBe(key);
    }
  );

  const parts = {
    product_id: "prod_01KB2ZQ5V0J8Q3F4W6X7Y8Z9AB",
    upload_id: "imgup_01KB2ZR0000000000000000000",
  };

  it("names the product and the upload, with the type extension", () => {
    expect(
      originalObjectKey({ ...parts, content_type: ProductImageType.JPEG })
    ).toBe(
      "products/prod_01KB2ZQ5V0J8Q3F4W6X7Y8Z9AB/uploads/imgup_01KB2ZR0000000000000000000.jpg"
    );
    expect(
      originalObjectKey({ ...parts, content_type: ProductImageType.PNG })
    ).toMatch(/\.png$/);
  });

  it.each(["../prod_1", "prod_1/x", "prod", "", "prod_1 "])(
    "rejects the product ID %j",
    (product_id) => {
      expect(() =>
        originalObjectKey({
          ...parts,
          product_id,
          content_type: ProductImageType.JPEG,
        })
      ).toThrow("product_id must be a Medusa ID to form an object key");
    }
  );
});
