import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Storage } from "@google-cloud/storage";
import { getTestServer } from "@google-cloud/functions-framework/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import "../src/index.ts";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  createCloudStorageClient,
  ObjectChangedError,
  ObjectExistsError,
  ObjectNotFoundError,
  ObjectTooLargeError,
  readCurrentObject,
  type StoredObject,
} from "../src/shared/cloud-storage.ts";
import { STORAGE_OBJECT_FINALIZED } from "../src/shared/storage-event.ts";
import {
  derivativeKey,
  PRODUCT_IMAGE_FUNCTION_NAME,
  resultKey,
  type ImageResult,
} from "../src/image/index.ts";
import { flatPng, jpeg, md5Base64, png } from "./images.ts";

/**
 * The image function (CMPE 48A task I3) behind the real Functions Framework
 * server, on buckets of a local Cloud Storage emulator (fake-gcs-server).
 *
 * | Variable                      | Use                                                         |
 * | ----------------------------- | ----------------------------------------------------------- |
 * | `CLOUD_STORAGE_EMULATOR_HOST` | A loopback emulator, for example `127.0.0.1:4443`           |
 * | `FUNCTION_TEST_OUTPUT_DIR`    | The run summary with the generations. Default: not written. |
 *
 * Each run creates its own three buckets, so runs that share one emulator
 * do not see each other. The test sends each event as the binary CloudEvent
 * of an Eventarc Cloud Storage trigger.
 */

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const requireLoopbackStorageEmulator = (): string => {
  const host = process.env.CLOUD_STORAGE_EMULATOR_HOST?.trim();
  if (!host) {
    throw new Error(
      "The image emulator tests need CLOUD_STORAGE_EMULATOR_HOST to point at a local Cloud Storage emulator"
    );
  }
  const name = host.replace(/:\d+$/, "").toLowerCase();
  if (!LOOPBACK_HOSTS.includes(name)) {
    throw new Error(`CLOUD_STORAGE_EMULATOR_HOST must be a loopback address, not ${name}`);
  }
  return host;
};

const run = `i3-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
const bucketNames = {
  originals: `${run}-originals`,
  catalog: `${run}-catalog`,
  results: `${run}-results`,
};
const productId = `prod_${run.replace(/-/g, "")}`;

let storage: Storage;
let originals: CloudStorageBucket;
let catalog: CloudStorageBucket;
let results: CloudStorageBucket;
let server: Server;
let base: string;
const summary: Record<string, unknown>[] = [];

beforeAll(async () => {
  requireLoopbackStorageEmulator();
  process.env.CLOUD_STORAGE_ORIGINALS_BUCKET = bucketNames.originals;
  process.env.CLOUD_STORAGE_CATALOG_BUCKET = bucketNames.catalog;
  process.env.CLOUD_STORAGE_IMAGE_RESULTS_BUCKET = bucketNames.results;
  storage = createCloudStorageClient(buildCloudStorageClientConfig());
  for (const name of Object.values(bucketNames)) {
    await storage.createBucket(name);
  }
  originals = new CloudStorageBucket(storage, bucketNames.originals);
  catalog = new CloudStorageBucket(storage, bucketNames.catalog);
  results = new CloudStorageBucket(storage, bucketNames.results);
  server = getTestServer(PRODUCT_IMAGE_FUNCTION_NAME);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server?.close(resolve));
  const directory = process.env.FUNCTION_TEST_OUTPUT_DIR?.trim();
  if (directory) {
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, "image-function-summary.json"),
      `${JSON.stringify({ run, buckets: bucketNames, cases: summary }, null, 2)}\n`
    );
  }
});

let uploads = 0;

/** Writes an original as the API does: create-only, with its metadata. */
const uploadOriginal = async (
  data: Buffer,
  extension: "jpg" | "png",
  contentType = extension === "jpg" ? "image/jpeg" : "image/png",
  uploadId = `imgup_${run.replace(/-/g, "")}${(uploads += 1)}`
) => {
  const key = `products/${productId}/uploads/${uploadId}.${extension}`;
  const stored = await originals.createObject(key, data, {
    contentType,
    metadata: { upload_id: uploadId, product_id: productId, expected_media_version: "1" },
  });
  return { ...stored, base: key.replace(/\.(jpg|png)$/, ""), uploadId };
};

/** Sends the binary CloudEvent of an Eventarc Cloud Storage trigger. */
const deliver = async (object: StoredObject, id = `evt-${object.generation}`) => {
  const response = await fetch(base, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "ce-specversion": "1.0",
      "ce-id": id,
      "ce-type": STORAGE_OBJECT_FINALIZED,
      "ce-source": `//storage.googleapis.com/projects/_/buckets/${object.bucket}`,
      "ce-subject": `objects/${object.key}`,
      "ce-time": new Date().toISOString(),
    },
    body: JSON.stringify({
      kind: "storage#object",
      bucket: object.bucket,
      name: object.key,
      generation: object.generation,
      size: String(object.size),
      contentType: object.contentType,
      md5Hash: object.md5Hash,
      metadata: object.metadata,
    }),
  });
  return response.status;
};

const readJson = async (key: string, generation: string) =>
  JSON.parse(
    (await results.readObject(key, generation, 1024 * 1024)).toString("utf8")
  ) as ImageResult;

const listKeys = async (bucket: CloudStorageBucket, prefix: string) => {
  const [files] = await storage.bucket(bucket.name).getFiles({ prefix });
  return files.map((file) => file.name).sort();
};

describe("CloudStorageBucket on the emulator", () => {
  it("creates an object once and refuses to replace it", async () => {
    const key = `adapter/${run}/once.bin`;
    const stored = await catalog.createObject(key, Buffer.from("first"), {
      contentType: "application/octet-stream",
      cacheControl: "no-store",
      metadata: { a: "1" },
    });
    expect(stored).toMatchObject({
      bucket: bucketNames.catalog,
      key,
      size: 5,
      md5Hash: md5Base64(Buffer.from("first")),
      metadata: { a: "1" },
    });
    expect(stored.generation).toMatch(/^[1-9][0-9]*$/);
    await expect(
      catalog.createObject(key, Buffer.from("second"), { contentType: "text/plain" })
    ).rejects.toBeInstanceOf(ObjectExistsError);
    expect(await catalog.getObject(key)).toEqual(stored);
    expect(await catalog.readObject(key, stored.generation, 5)).toEqual(Buffer.from("first"));
  });

  it("reads one generation within a byte bound", async () => {
    const key = `adapter/${run}/bounded.bin`;
    const stored = await catalog.createObject(key, Buffer.alloc(4096, 1), {
      contentType: "application/octet-stream",
    });
    await expect(catalog.readObject(key, stored.generation, 4095)).rejects.toBeInstanceOf(
      ObjectTooLargeError
    );
    await expect(
      catalog.readObject(key, String(BigInt(stored.generation) + 1n), 4096)
    ).rejects.toBeInstanceOf(ObjectNotFoundError);
    await expect(catalog.readObject(`${key}.missing`, "1", 4096)).rejects.toBeInstanceOf(
      ObjectNotFoundError
    );
    expect(await catalog.getObject(`${key}.missing`)).toBeUndefined();
  });

  it("replaces only the named generation and reads the live one", async () => {
    const key = `adapter/${run}/replaced.json`;
    const options = { contentType: "application/json", metadata: { a: "1" } };
    await expect(
      catalog.replaceObject(key, "1", Buffer.from("{}"), options)
    ).rejects.toBeInstanceOf(ObjectChangedError);
    const first = await catalog.createObject(key, Buffer.from('{"n":1}'), options);
    const second = await catalog.replaceObject(
      key,
      first.generation,
      Buffer.from('{"n":2}'),
      options
    );
    expect(BigInt(second.generation)).toBeGreaterThan(BigInt(first.generation));
    expect(second).toMatchObject({ key, size: 7, metadata: { a: "1" } });
    // The first generation is gone, so a stale writer cannot replace it.
    await expect(
      catalog.replaceObject(key, first.generation, Buffer.from('{"n":3}'), options)
    ).rejects.toBeInstanceOf(ObjectChangedError);
    expect(await readCurrentObject(catalog, key, 1024)).toEqual({
      object: second,
      data: Buffer.from('{"n":2}'),
    });
    expect(await readCurrentObject(catalog, `${key}.missing`, 1024)).toBeUndefined();
    await expect(readCurrentObject(catalog, key, 6)).rejects.toBeInstanceOf(
      ObjectTooLargeError
    );
  });
});

describe("the image function on the emulator", () => {
  it("converts an original, acknowledges replays and keeps byte-stable derivatives", async () => {
    const original = await uploadOriginal(await jpeg(2000, 1500), "jpg");

    expect(await deliver(original)).toBe(204);

    const key = resultKey(original.base, original.generation);
    const derivativeKeys = [320, 1024].map((size) =>
      derivativeKey(original.base, original.generation, size)
    );
    expect(await listKeys(catalog, `${original.base}/`)).toEqual([...derivativeKeys].sort());
    expect(await listKeys(results, `${original.base}/`)).toEqual([key]);
    const stored = (await results.getObject(key))!;
    const result = await readJson(key, stored.generation);
    if (result.status !== "succeeded") throw new Error(JSON.stringify(result));
    expect(result.original).toMatchObject({
      generation: original.generation,
      upload_id: original.uploadId,
      width: 2000,
      height: 1500,
    });
    const derivatives = await Promise.all(
      result.derivatives.map(async (derivative) => {
        const object = (await catalog.getObject(derivative.key))!;
        const data = await catalog.readObject(derivative.key, object.generation, 4 * 1024 * 1024);
        return { object, data, derivative };
      })
    );
    for (const { object, data, derivative } of derivatives) {
      expect(object).toMatchObject({
        generation: derivative.generation,
        size: derivative.size,
        md5Hash: derivative.md5_hash,
        contentType: "image/webp",
      });
      expect(md5Base64(data)).toBe(derivative.md5_hash);
    }
    expect(result.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [320, 240],
      [1024, 768],
    ]);

    // A replay of the same generation writes nothing.
    expect(await deliver(original, "evt-replay")).toBe(204);
    expect((await results.getObject(key))!.generation).toBe(stored.generation);

    // Without its result, a replay converts again and finds the same bytes,
    // so it keeps both stored derivatives and writes the same result.
    await storage.bucket(bucketNames.results).file(key).delete();
    expect(await deliver(original, "evt-after-loss")).toBe(204);
    const replayed = await readJson(key, (await results.getObject(key))!.generation);
    if (replayed.status !== "succeeded") throw new Error(JSON.stringify(replayed));
    expect(replayed.derivatives).toEqual(result.derivatives);
    for (const { object } of derivatives) {
      expect((await catalog.getObject(object.key))!.generation).toBe(object.generation);
    }

    summary.push({
      case: "converted and replayed",
      upload_id: original.uploadId,
      original_generation: original.generation,
      original_size: original.size,
      result_key: key,
      derivatives: result.derivatives.map(({ key: k, generation, size, md5_hash }) => ({
        key: k,
        generation,
        size,
        md5_hash,
      })),
    });
  });

  it("keeps a PNG that fits the boxes at its own size", async () => {
    const original = await uploadOriginal(await png(300, 200, 4), "png");
    expect(await deliver(original)).toBe(204);
    const key = resultKey(original.base, original.generation);
    const result = await readJson(key, (await results.getObject(key))!.generation);
    if (result.status !== "succeeded") throw new Error(JSON.stringify(result));
    expect(result.derivatives.map(({ width, height }) => [width, height])).toEqual([
      [300, 200],
      [300, 200],
    ]);
  });

  it.each([
    ["a PNG named .jpg", async () => png(64, 64), "jpg" as const, undefined, "SIGNATURE_MISMATCH"],
    [
      "corrupt JPEG bytes",
      async () => (await jpeg(640, 480)).subarray(0, 900),
      "jpg" as const,
      undefined,
      "INVALID_IMAGE",
    ],
    ["a GIF object type", async () => jpeg(64, 64), "jpg" as const, "image/gif", "UNSUPPORTED_MEDIA_TYPE"],
    ["more than 16 megapixels", async () => flatPng(4001, 4000), "png" as const, undefined, "DECODED_TOO_LARGE"],
    [
      "more than 5 MiB",
      async () => Buffer.concat([await png(8, 8), Buffer.alloc(5 * 1024 * 1024)]),
      "png" as const,
      undefined,
      "FILE_TOO_LARGE",
    ],
  ])("writes a failed result and no catalog image for %s", async (name, make, extension, type, code) => {
    const original = await uploadOriginal(await make(), extension, type);
    expect(await deliver(original)).toBe(204);
    const key = resultKey(original.base, original.generation);
    const result = await readJson(key, (await results.getObject(key))!.generation);
    expect(result).toMatchObject({ status: "failed", failure: { code } });
    expect(await listKeys(catalog, `${original.base}/`)).toEqual([]);
    // A replay keeps the bounded failure.
    expect(await deliver(original, `${original.generation}-replay`)).toBe(204);
    expect(await listKeys(results, `${original.base}/`)).toEqual([key]);
    summary.push({
      case: name,
      upload_id: original.uploadId,
      original_generation: original.generation,
      original_size: original.size,
      result_key: key,
      failure: result.status === "failed" ? result.failure : undefined,
    });
  });

  it("writes a failed result for a generation that no longer exists", async () => {
    const first = await uploadOriginal(await jpeg(64, 64), "jpg");
    await storage.bucket(bucketNames.originals).file(first.key).delete();
    expect(await deliver(first)).toBe(204);
    const key = resultKey(first.base, first.generation);
    expect(await readJson(key, (await results.getObject(key))!.generation)).toMatchObject({
      status: "failed",
      failure: { code: "ORIGINAL_NOT_FOUND" },
    });
    expect(await listKeys(catalog, `${first.base}/`)).toEqual([]);
  });

  it("ignores an object outside the originals layout", async () => {
    const stored = await originals.createObject(`stray/${run}.jpg`, await jpeg(16, 16), {
      contentType: "image/jpeg",
    });
    const before = [await listKeys(results, ""), await listKeys(catalog, "")];
    expect(await deliver(stored)).toBe(204);
    expect([await listKeys(results, ""), await listKeys(catalog, "")]).toEqual(before);
  });
});
