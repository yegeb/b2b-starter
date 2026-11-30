import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import sharp, { type Sharp } from "sharp";
import {
  ObjectExistsError,
  ObjectNotFoundError,
  ObjectTooLargeError,
  type CreateObjectOptions,
  type ObjectStore,
  type StoredObject,
} from "../src/shared/cloud-storage.ts";
import { STORAGE_OBJECT_FINALIZED } from "../src/shared/storage-event.ts";

/**
 * Synthetic images, the image fixtures and an in-memory object store for the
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

export const md5Base64 = (data: Buffer) =>
  createHash("md5").update(data).digest("base64");

type MemoryObject = StoredObject & { data: Buffer; cacheControl?: string };

/**
 * An `ObjectStore` in memory with the create-only semantics of Cloud
 * Storage. `fail` makes the next calls of one operation throw.
 */
export class InMemoryObjectStore implements ObjectStore {
  readonly name: string;
  readonly objects = new Map<string, MemoryObject>();
  /** Every generation ever written, also after a replacement. */
  readonly generations = new Map<string, Buffer>();
  private nextGeneration = 1_796_000_000_000_000;
  private failures: Partial<
    Record<"createObject" | "getObject" | "readObject", Error[]>
  > = {};
  /** Keys whose create fails after the object is stored. */
  readonly lostResponses = new Set<string>();

  constructor(name: string) {
    this.name = name;
  }

  fail(operation: "createObject" | "getObject" | "readObject", error: Error) {
    (this.failures[operation] ??= []).push(error);
  }

  private takeFailure(operation: "createObject" | "getObject" | "readObject") {
    const error = this.failures[operation]?.shift();
    if (error) throw error;
  }

  /** Stores `data` at `key` as a new generation, as a direct upload does. */
  put(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): StoredObject {
    const generation = String((this.nextGeneration += 1));
    const stored: MemoryObject = {
      bucket: this.name,
      key,
      generation,
      size: data.length,
      contentType: options.contentType,
      md5Hash: md5Base64(data),
      metadata: { ...(options.metadata ?? {}) },
      data: Buffer.from(data),
      ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}),
    };
    this.objects.set(key, stored);
    this.generations.set(`${key}#${generation}`, stored.data);
    return this.describe(stored);
  }

  delete(key: string) {
    this.objects.delete(key);
  }

  private describe(object: MemoryObject): StoredObject {
    const { data: _data, cacheControl: _cacheControl, ...stored } = object;
    return { ...stored, metadata: { ...stored.metadata } };
  }

  async createObject(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): Promise<StoredObject> {
    this.takeFailure("createObject");
    if (this.objects.has(key)) {
      throw new ObjectExistsError(this.name, key);
    }
    const stored = this.put(key, data, options);
    if (this.lostResponses.delete(key)) {
      throw new Error("socket hang up after the write");
    }
    return stored;
  }

  async getObject(key: string): Promise<StoredObject | undefined> {
    this.takeFailure("getObject");
    const object = this.objects.get(key);
    return object ? this.describe(object) : undefined;
  }

  async readObject(
    key: string,
    generation: string,
    maxBytes: number
  ): Promise<Buffer> {
    this.takeFailure("readObject");
    const object = this.objects.get(key);
    if (!object || object.generation !== generation) {
      throw new ObjectNotFoundError(this.name, key, generation);
    }
    if (object.data.length > maxBytes) {
      throw new ObjectTooLargeError(maxBytes);
    }
    return Buffer.from(object.data);
  }

  /** The stored content of `key`. */
  content(key: string): Buffer | undefined {
    return this.objects.get(key)?.data;
  }

  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}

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
