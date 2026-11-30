import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  flatPng,
  gradient,
  jpeg,
  noise,
  png,
  withPngDimensions,
} from "../../test/images.ts";
import {
  convertProductImage,
  ImageFailureCode,
  ImageRejection,
  PRODUCT_IMAGE_LIMITS,
  type ImageLimits,
} from "./convert.ts";
import { PRODUCT_IMAGE_MAX_BYTES, PRODUCT_IMAGE_MAX_PIXELS } from "./originals.ts";

const rejection = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => undefined,
    (thrown: unknown) => thrown
  );
  expect(error).toBeInstanceOf(ImageRejection);
  return error as ImageRejection;
};

const decoded = async (data: Buffer) => {
  const metadata = await sharp(data).metadata();
  return {
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    hasAlpha: metadata.hasAlpha,
    exif: metadata.exif,
  };
};

describe("convertProductImage", () => {
  it("keeps the I2 to I4 limits: 5 MiB, 16 megapixels, 320 and 1024 px", () => {
    expect(PRODUCT_IMAGE_MAX_BYTES).toBe(5_242_880);
    expect(PRODUCT_IMAGE_MAX_PIXELS).toBe(16_000_000);
    expect(PRODUCT_IMAGE_LIMITS.derivatives.map((limit) => limit.maxDimension)).toEqual([
      320, 1024,
    ]);
  });

  it("scales a JPEG down into 320 and 1024 px WebP derivatives", async () => {
    const converted = await convertProductImage(await jpeg(2000, 1500), "image/jpeg");
    expect(converted.width).toBe(2000);
    expect(converted.height).toBe(1500);
    expect(
      converted.derivatives.map(({ maxDimension, contentType, width, height }) => ({
        maxDimension,
        contentType,
        width,
        height,
      }))
    ).toEqual([
      { maxDimension: 320, contentType: "image/webp", width: 320, height: 240 },
      { maxDimension: 1024, contentType: "image/webp", width: 1024, height: 768 },
    ]);
    for (const derivative of converted.derivatives) {
      expect(await decoded(derivative.data)).toMatchObject({
        format: "webp",
        width: derivative.width,
        height: derivative.height,
      });
    }
  });

  it("fits a portrait image by its height", async () => {
    const converted = await convertProductImage(await png(600, 1200), "image/png");
    expect(converted.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [160, 320],
      [600, 1200].map((side) => Math.round((side * 1024) / 1200)),
    ]);
  });

  it("never scales an image up", async () => {
    const converted = await convertProductImage(await png(200, 100, 4), "image/png");
    expect(converted.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [200, 100],
      [200, 100],
    ]);
    // The 1024 px box also keeps an image between the two sizes.
    const middle = await convertProductImage(await jpeg(800, 600), "image/jpeg");
    expect(middle.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [320, 240],
      [800, 600],
    ]);
  });

  it("keeps the alpha channel of a PNG", async () => {
    const converted = await convertProductImage(await png(64, 64, 4), "image/png");
    expect((await decoded(converted.derivatives[0]!.data)).hasAlpha).toBe(true);
  });

  it("turns the image upright by its EXIF orientation and drops the metadata", async () => {
    // Orientation 6: the stored 400 x 200 pixels show a 200 x 400 image.
    const rotated = await gradient(400, 200)
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    expect((await sharp(rotated).metadata()).orientation).toBe(6);
    const converted = await convertProductImage(rotated, "image/jpeg");
    expect(converted.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [160, 320],
      [200, 400],
    ]);
    for (const derivative of converted.derivatives) {
      const metadata = await decoded(derivative.data);
      expect([metadata.width, metadata.height]).toEqual([
        derivative.width,
        derivative.height,
      ]);
      expect(metadata.exif).toBeUndefined();
    }
  });

  it("returns the same bytes for the same input", async () => {
    const original = await noise(1500, 1100, 3).jpeg({ quality: 90 }).toBuffer();
    const first = await convertProductImage(original, "image/jpeg");
    const second = await convertProductImage(original, "image/jpeg");
    expect(second.derivatives.map((derivative) => derivative.data)).toEqual(
      first.derivatives.map((derivative) => derivative.data)
    );
  });

  it("stays inside the byte caps for noise, the content that compresses worst", async () => {
    // An RGBA PNG of noise near the decoded cap does not fit 5 MiB, so
    // the largest that fits stands for the worst accepted input.
    const original = await noise(1150, 1150, 4).png().toBuffer();
    expect(original.length).toBeLessThanOrEqual(PRODUCT_IMAGE_MAX_BYTES);
    const converted = await convertProductImage(original, "image/png");
    converted.derivatives.forEach((derivative, index) => {
      expect(derivative.data.length).toBeLessThanOrEqual(
        PRODUCT_IMAGE_LIMITS.derivatives[index]!.maxBytes
      );
    });
  });

  it("accepts exactly the decoded cap and rejects one more row", async () => {
    const limits: ImageLimits = { ...PRODUCT_IMAGE_LIMITS, maxPixels: 100 * 100 };
    await expect(
      convertProductImage(await png(100, 100), "image/png", limits)
    ).resolves.toBeDefined();
    const error = await rejection(
      convertProductImage(await png(100, 101), "image/png", limits)
    );
    expect(error.code).toBe(ImageFailureCode.DECODED_TOO_LARGE);
  });

  it("rejects a real image above 16 megapixels", async () => {
    const original = await flatPng(4001, 4000);
    expect(original.length).toBeLessThan(PRODUCT_IMAGE_MAX_BYTES);
    const error = await rejection(convertProductImage(original, "image/png"));
    expect(error.code).toBe(ImageFailureCode.DECODED_TOO_LARGE);
    expect(error.message).toBe(
      "the image has 4001 x 4000 pixels. The limit is 16000000 pixels."
    );
  });

  it("rejects a decompression bomb by its header, before it decodes the pixels", async () => {
    const bomb = withPngDimensions(await png(8, 8), 60_000, 60_000);
    const started = Date.now();
    const error = await rejection(convertProductImage(bomb, "image/png"));
    expect(error.code).toBe(ImageFailureCode.DECODED_TOO_LARGE);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("rejects an empty file and a file above 5 MiB", async () => {
    expect((await rejection(convertProductImage(Buffer.alloc(0), "image/png"))).code).toBe(
      ImageFailureCode.EMPTY_FILE
    );
    const oversized = Buffer.concat([
      await png(8, 8),
      Buffer.alloc(PRODUCT_IMAGE_MAX_BYTES),
    ]);
    expect((await rejection(convertProductImage(oversized, "image/png"))).code).toBe(
      ImageFailureCode.FILE_TOO_LARGE
    );
  });

  it.each([
    ["a PNG declared as JPEG", () => png(8, 8), "image/jpeg" as const],
    ["a JPEG declared as PNG", () => jpeg(8, 8), "image/png" as const],
    [
      "a GIF",
      () => sharp({ create: { width: 8, height: 8, channels: 3, background: "#000" } }).gif().toBuffer(),
      "image/jpeg" as const,
    ],
    ["text", async () => Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), "image/png" as const],
  ])("rejects %s by its signature", async (_name, make, type) => {
    const error = await rejection(convertProductImage(await make(), type));
    expect(error.code).toBe(ImageFailureCode.SIGNATURE_MISMATCH);
  });

  it("rejects corrupt bytes behind a valid signature", async () => {
    const garbage = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.alloc(2048, 0x5a),
    ]);
    expect((await rejection(convertProductImage(garbage, "image/jpeg"))).code).toBe(
      ImageFailureCode.INVALID_IMAGE
    );
  });

  it("rejects a truncated JPEG and a truncated PNG", async () => {
    const photo = await noise(600, 400, 3).jpeg().toBuffer();
    const truncatedJpeg = await rejection(
      convertProductImage(photo.subarray(0, photo.length >> 1), "image/jpeg")
    );
    expect(truncatedJpeg.code).toBe(ImageFailureCode.INVALID_IMAGE);
    const graphic = await noise(600, 400, 3).png().toBuffer();
    const truncatedPng = await rejection(
      convertProductImage(graphic.subarray(0, graphic.length >> 1), "image/png")
    );
    expect(truncatedPng.code).toBe(ImageFailureCode.INVALID_IMAGE);
  });

  it("rejects a derivative above its byte cap", async () => {
    const limits: ImageLimits = {
      ...PRODUCT_IMAGE_LIMITS,
      derivatives: [{ maxDimension: 320, maxBytes: 1_000 }],
    };
    const error = await rejection(
      convertProductImage(await noise(400, 400, 3).png().toBuffer(), "image/png", limits)
    );
    expect(error.code).toBe(ImageFailureCode.OUTPUT_TOO_LARGE);
  });
});
