import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp, { type Sharp } from "sharp";
import type { StoredObject } from "../src/shared/cloud-storage.ts";
import { STORAGE_OBJECT_FINALIZED } from "../src/shared/storage-event.ts";

export { InMemoryObjectStore, md5Base64 } from "./object-store.ts";

/**
 * Synthetic images and the image fixtures for the
 * image function tests (CMPE 48A task I3). Every image is generated here, so
 * no test reads a photo or a customer file.
 */

const readFixture = <T>(path: string): T =>
  JSON.parse(
    readFileSync(new URL(`../fixtures/${path}`, import.meta.url), "utf8")
  ) as T;

export type OriginalKeyFixture = {
  product_id: string;
  upload_id: string;
  content_type: "image/jpeg" | "image/png";
  key: string;
  base: string;
};

export const originalKeys = readFixture<{
  accepted: OriginalKeyFixture[];
  rejected: string[];
}>("images/v1/originals.json");

export const resultFixtures = readFixture<{
  succeeded: Record<string, unknown>;
  failed: Record<string, unknown>;
}>("images/v1/results.json");

export const configCases = readFixture<{
  emulator_host: {
    accepted: { input: string; host: string }[];
    rejected: string[];
    message: string;
  };
  bucket: {
    accepted: { input: string; name: string }[];
    rejected: string[];
    message_suffix: string;
  };
  client_emulator_variable: { name: string; value: string; message: string };
}>("cloud-storage/v1/config-cases.json");

/** Pseudo-random pixels: the content that compresses worst. */
export const noise = (
  width: number,
  height: number,
  channels: 3 | 4,
  seed = 1
): Sharp => {
  const pixels = Buffer.alloc(width * height * channels);
  let state = seed;
  for (let index = 0; index < pixels.length; index += 1) {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    pixels[index] = (state >> 16) & 0xff;
  }
  return sharp(pixels, { raw: { width, height, channels } });
};

/** A smooth gradient, a typical photo-like content. */
export const gradient = (
  width: number,
  height: number,
  channels: 3 | 4 = 3
): Sharp => {
  const pixels = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * channels;
      pixels[offset] = Math.round((x / width) * 255);
      pixels[offset + 1] = Math.round((y / height) * 255);
      pixels[offset + 2] = 128;
      if (channels === 4) pixels[offset + 3] = x < width / 2 ? 255 : 64;
    }
  }
  return sharp(pixels, { raw: { width, height, channels } });
};

export const jpeg = (width: number, height: number) =>
  gradient(width, height).jpeg({ quality: 85 }).toBuffer();

export const png = (width: number, height: number, channels: 3 | 4 = 3) =>
  gradient(width, height, channels).png().toBuffer();

/** A single-colour PNG: a large decoded size in few bytes. */
export const flatPng = (width: number, height: number) =>
  sharp({
    create: { width, height, channels: 3, background: "#ffffff" },
  })
    .png()
    .toBuffer();

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

const crc32 = (data: Buffer) => {
  let crc = 0xffffffff;
  for (const byte of data) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/**
 * `source`, a PNG, with the IHDR dimensions replaced and the chunk CRC
 * fixed: a decompression bomb whose header claims `width` x `height`.
 */
export const withPngDimensions = (
  source: Buffer,
  width: number,
  height: number
): Buffer => {
  const copy = Buffer.from(source);
  // Signature (8), length (4), "IHDR" (4), then width and height.
  copy.writeUInt32BE(width, 16);
  copy.writeUInt32BE(height, 20);
  copy.writeUInt32BE(crc32(copy.subarray(12, 29)), 29);
  return copy;
};

/** A finalized CloudEvent for one object generation. */
export const finalizedEvent = (
  object: StoredObject,
  overrides: { id?: string; time?: string; data?: Record<string, unknown> } = {}
) => ({
  specversion: "1.0",
  id: overrides.id ?? `evt-${object.generation}`,
  source: `//storage.googleapis.com/projects/_/buckets/${object.bucket}`,
  type: STORAGE_OBJECT_FINALIZED,
  subject: `objects/${object.key}`,
  time: overrides.time ?? new Date().toISOString(),
  data: {
    kind: "storage#object",
    bucket: object.bucket,
    name: object.key,
    generation: object.generation,
    metageneration: "1",
    size: String(object.size),
    contentType: object.contentType,
    md5Hash: object.md5Hash,
    metadata: object.metadata,
    ...(overrides.data ?? {}),
  },
});
