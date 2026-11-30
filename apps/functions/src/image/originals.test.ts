import { describe, expect, it } from "vitest";
import { originalKeys } from "../../test/images.ts";
import {
  parseOriginalKey,
  parseProductImageType,
  sniffProductImageType,
} from "./originals.ts";
import { derivativeKey, resultKey } from "./result.ts";

describe("parseOriginalKey", () => {
  it.each(originalKeys.accepted)("reads $key", (fixture) => {
    expect(parseOriginalKey(fixture.key)).toEqual({
      product_id: fixture.product_id,
      upload_id: fixture.upload_id,
      content_type: fixture.content_type,
      base: fixture.base,
    });
  });

  it.each(originalKeys.rejected)("ignores %s", (key) => {
    expect(parseOriginalKey(key)).toBeUndefined();
  });

  it("never reads a derivative or a result key as an original", () => {
    for (const fixture of originalKeys.accepted) {
      for (const key of [
        derivativeKey(fixture.base, "1796047454885990", 320),
        derivativeKey(fixture.base, "1796047454885990", 1024),
        resultKey(fixture.base, "1796047454885990"),
      ]) {
        expect(key.startsWith(`${fixture.base}/1796047454885990`)).toBe(true);
        expect(parseOriginalKey(key)).toBeUndefined();
      }
    }
  });
});

describe("the signature and type checks of the API", () => {
  it("sniffs JPEG and PNG and nothing shorter than 8 bytes", () => {
    expect(sniffProductImageType(Buffer.from("ffd8ffe000104a46", "hex"))).toBe("image/jpeg");
    expect(sniffProductImageType(Buffer.from("89504e470d0a1a0a", "hex"))).toBe("image/png");
    expect(sniffProductImageType(Buffer.from("ffd8ff", "hex"))).toBeUndefined();
    expect(sniffProductImageType(Buffer.from("GIF89a\0\0"))).toBeUndefined();
  });

  it("parses a Content-Type value", () => {
    expect(parseProductImageType("Image/PNG; charset=binary")).toBe("image/png");
    expect(parseProductImageType("image/gif")).toBeUndefined();
    expect(parseProductImageType(undefined)).toBeUndefined();
  });
});
