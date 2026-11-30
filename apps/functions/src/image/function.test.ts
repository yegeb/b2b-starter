import { beforeEach, describe, expect, it } from "vitest";
import {
  finalizedEvent,
  flatPng,
  InMemoryObjectStore,
  jpeg,
  md5Base64,
  originalKeys,
  png,
  resultFixtures,
} from "../../test/images.ts";
import type { StoredObject } from "../shared/cloud-storage.ts";
import {
  createImageFunction,
  DEFAULT_MAX_IMAGE_EVENT_AGE_MS,
  RetryableImageError,
  type ImageFunction,
  type ImageLogEntry,
} from "./function.ts";
import { derivativeKey, resultKey, type ImageResult } from "./result.ts";

const [jpegKey, pngKey] = originalKeys.accepted as [
  (typeof originalKeys.accepted)[number],
  (typeof originalKeys.accepted)[number],
];

let originals: InMemoryObjectStore;
let catalog: InMemoryObjectStore;
let results: InMemoryObjectStore;
let logs: ImageLogEntry[];
let clock: number;
let fn: ImageFunction;

beforeEach(() => {
  originals = new InMemoryObjectStore("b2b-product-originals");
  catalog = new InMemoryObjectStore("b2b-product-catalog");
  results = new InMemoryObjectStore("b2b-product-image-results");
  logs = [];
  clock = Date.parse("2026-11-30T14:05:00.000Z");
  fn = createImageFunction({
    name: "image-unit",
    originals,
    catalog,
    results,
    logger: (entry) => logs.push(entry),
    now: () => clock,
  });
});

const upload = (
  fixture: typeof jpegKey,
  data: Buffer,
  contentType: string = fixture.content_type,
  metadata: Record<string, string> = {
    upload_id: fixture.upload_id,
    product_id: fixture.product_id,
    expected_media_version: "1",
  }
): StoredObject => originals.put(fixture.key, data, { contentType, metadata });

const eventOf = (object: StoredObject, time = "2026-11-30T14:04:14.885Z") =>
  finalizedEvent(object, { time });

const storedResult = (key: string): ImageResult =>
  JSON.parse(results.content(key)!.toString("utf8")) as ImageResult;

/** The shape of a value: object keys and leaf types, recursively. */
const shapeOf = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(shapeOf);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, shapeOf(entry)])
    );
  }
  return typeof value;
};

describe("the image function", () => {
  it("writes both derivatives, then a succeeded result keyed by original and generation", async () => {
    const original = upload(jpegKey, await jpeg(2000, 1500));
    const order: string[] = [];
    for (const store of [catalog, results]) {
      const create = store.createObject.bind(store);
      store.createObject = async (key, data, options) => {
        order.push(`${store.name}/${key}`);
        return create(key, data, options);
      };
    }

    const outcome = await fn.handle(eventOf(original));

    const keys = [320, 1024].map((size) =>
      derivativeKey(jpegKey.base, original.generation, size)
    );
    const key = resultKey(jpegKey.base, original.generation);
    expect(outcome).toMatchObject({ outcome: "succeeded", resultKey: key });
    expect(keys).toEqual([
      `${jpegKey.base}/${original.generation}/320.webp`,
      `${jpegKey.base}/${original.generation}/1024.webp`,
    ]);
    expect(order).toEqual([
      `b2b-product-catalog/${keys[0]}`,
      `b2b-product-catalog/${keys[1]}`,
      `b2b-product-image-results/${key}`,
    ]);
    expect(catalog.keys()).toEqual([...keys].sort());
    expect(results.keys()).toEqual([key]);
    expect(originals.keys()).toEqual([jpegKey.key]);

    const result = storedResult(key);
    expect(result).toMatchObject({
      version: 1,
      status: "succeeded",
      original: {
        bucket: "b2b-product-originals",
        key: jpegKey.key,
        generation: original.generation,
        product_id: jpegKey.product_id,
        upload_id: jpegKey.upload_id,
        content_type: "image/jpeg",
        size: original.size,
        width: 2000,
        height: 1500,
      },
      event_id: `evt-${original.generation}`,
      processed_at: "2026-11-30T14:05:00.000Z",
    });
    if (result.status !== "succeeded") throw new Error("not succeeded");
    expect(result.derivatives).toEqual(
      [
        [320, 320, 240],
        [1024, 1024, 768],
      ].map(([size, width, height], index) => {
        const stored = catalog.objects.get(keys[index]!)!;
        return {
          max_dimension: size,
          bucket: "b2b-product-catalog",
          key: keys[index],
          generation: stored.generation,
          content_type: "image/webp",
          size: stored.size,
          width,
          height,
          md5_hash: md5Base64(stored.data),
        };
      })
    );
    // The worker (I4) reads results with the shape of the fixture, and the
    // fixture keys follow the same layout.
    const fixture = resultFixtures.succeeded as unknown as ImageResult;
    if (fixture.status !== "succeeded") throw new Error("not succeeded");
    const fixtureBase = fixture.original.key.replace(/\.(jpg|png)$/, "");
    expect(fixture.derivatives.map((derivative) => derivative.key)).toEqual(
      fixture.derivatives.map((derivative) =>
        derivativeKey(fixtureBase, fixture.original.generation, derivative.max_dimension)
      )
    );
    expect(shapeOf(result)).toEqual(shapeOf(resultFixtures.succeeded));
    expect(catalog.objects.get(keys[0]!)).toMatchObject({
      contentType: "image/webp",
      cacheControl: "public, max-age=31536000, immutable",
      metadata: {
        product_id: jpegKey.product_id,
        upload_id: jpegKey.upload_id,
        original_generation: original.generation,
      },
    });
    expect(results.objects.get(key)).toMatchObject({
      contentType: "application/json",
      cacheControl: "no-store",
      metadata: { status: "succeeded", original_generation: original.generation },
    });
    expect(logs).toEqual([
      expect.objectContaining({ severity: "INFO", outcome: "succeeded", upload_id: jpegKey.upload_id }),
    ]);
  });

  it("acknowledges a replay of the same generation without a read or a write", async () => {
    const original = upload(pngKey, await png(900, 700, 4));
    await fn.handle(eventOf(original));
    // The result decides: a replay never reads or converts the original again.
    originals.readObject = async () => {
      throw new Error("a replay must not read the original");
    };
    const before = [...catalog.objects.values(), ...results.objects.values()].map(
      ({ key, generation, md5Hash }) => ({ key, generation, md5Hash })
    );

    for (let replay = 0; replay < 3; replay += 1) {
      expect(await fn.handle(eventOf(original))).toEqual({
        outcome: "duplicate",
        resultKey: resultKey(pngKey.base, original.generation),
      });
    }

    expect(
      [...catalog.objects.values(), ...results.objects.values()].map(
        ({ key, generation, md5Hash }) => ({ key, generation, md5Hash })
      )
    ).toEqual(before);
    expect(logs.filter((entry) => entry.outcome === "duplicate")).toHaveLength(3);
  });

  it("finishes a replay after a partial write with the same derivative bytes", async () => {
    const original = upload(jpegKey, await jpeg(1600, 1200));
    catalog.lostResponses.add(derivativeKey(jpegKey.base, original.generation, 1024));

    await expect(fn.handle(eventOf(original))).rejects.toBeInstanceOf(RetryableImageError);
    expect(results.keys()).toEqual([]);
    const partial = new Map(
      [...catalog.objects.values()].map((object) => [object.key, object.generation])
    );
    expect(partial.size).toBe(2);
    expect(logs.at(-1)).toMatchObject({ severity: "WARNING", outcome: "retry", terminal: false });

    const outcome = await fn.handle(eventOf(original));

    expect(outcome.outcome).toBe("succeeded");
    // No derivative was replaced: the replay kept both stored generations.
    for (const [key, generation] of partial) {
      expect(catalog.objects.get(key)!.generation).toBe(generation);
    }
    const result = storedResult(resultKey(jpegKey.base, original.generation));
    if (result.status !== "succeeded") throw new Error("not succeeded");
    expect(result.derivatives.map((derivative) => derivative.generation)).toEqual(
      [320, 1024].map((size) =>
        partial.get(derivativeKey(jpegKey.base, original.generation, size))
      )
    );
  });

  it("acknowledges a replay after a result write whose response was lost", async () => {
    const original = upload(jpegKey, await jpeg(400, 300));
    results.lostResponses.add(resultKey(jpegKey.base, original.generation));
    await expect(fn.handle(eventOf(original))).rejects.toBeInstanceOf(RetryableImageError);
    expect(await fn.handle(eventOf(original))).toMatchObject({ outcome: "duplicate" });
    expect(storedResult(resultKey(jpegKey.base, original.generation)).status).toBe("succeeded");
  });

  it("lets two concurrent deliveries of one generation write one result", async () => {
    const original = upload(jpegKey, await jpeg(1200, 900));
    const outcomes = await Promise.all([
      fn.handle(eventOf(original)),
      fn.handle(eventOf(original)),
    ]);
    expect(outcomes.map((outcome) => outcome.outcome).sort()).toEqual([
      "duplicate",
      "succeeded",
    ]);
    expect(catalog.keys()).toHaveLength(2);
    expect(results.keys()).toHaveLength(1);
  });

  it("keys a new generation of the same original separately", async () => {
    const first = upload(jpegKey, await jpeg(800, 600));
    await fn.handle(eventOf(first));
    const firstObjects = new Map(
      [...catalog.objects.values()].map((object) => [object.key, object.generation])
    );
    const second = upload(jpegKey, await jpeg(600, 800));

    expect((await fn.handle(eventOf(second))).outcome).toBe("succeeded");

    expect(results.keys()).toEqual(
      [resultKey(jpegKey.base, first.generation), resultKey(jpegKey.base, second.generation)].sort()
    );
    expect(catalog.keys()).toHaveLength(4);
    for (const [key, generation] of firstObjects) {
      expect(catalog.objects.get(key)!.generation).toBe(generation);
    }
  });

  it("writes a failed result for an older generation that no longer exists", async () => {
    const first = upload(jpegKey, await jpeg(800, 600));
    upload(jpegKey, await jpeg(600, 800));

    const outcome = await fn.handle(eventOf(first));

    expect(outcome).toMatchObject({
      outcome: "failed",
      result: { failure: { code: "ORIGINAL_NOT_FOUND" } },
    });
    expect(catalog.keys()).toEqual([]);
  });

  describe("invalid media", () => {
    const expectFailure = async (
      original: StoredObject,
      code: string,
      reason?: string
    ) => {
      const outcome = await fn.handle(eventOf(original));
      const key = resultKey(
        original.key.replace(/\.(jpg|png)$/, ""),
        original.generation
      );
      expect(outcome).toMatchObject({ outcome: "failed", resultKey: key });
      const result = storedResult(key);
      expect(result).toMatchObject({
        version: 1,
        status: "failed",
        original: { key: original.key, generation: original.generation },
        failure: { code },
      });
      if (reason) expect(result.status === "failed" && result.failure.reason).toBe(reason);
      expect(shapeOf(result)).toEqual(shapeOf(resultFixtures.failed));
      expect(results.objects.get(key)!.metadata.status).toBe("failed");
      // No catalog image: the merchant sees a failed upload.
      expect(catalog.keys()).toEqual([]);
      expect(logs.at(-1)).toMatchObject({
        severity: "ERROR",
        outcome: "failed",
        terminal: true,
        code,
      });
      // A replay keeps the failure and writes nothing more.
      expect((await fn.handle(eventOf(original))).outcome).toBe("duplicate");
      expect(results.keys()).toEqual([key]);
      return result;
    };

    it("rejects an object type that is not the type of the key", async () => {
      await expectFailure(
        upload(jpegKey, await jpeg(64, 64), "image/gif"),
        "UNSUPPORTED_MEDIA_TYPE"
      );
    });

    it("rejects bytes that are not the declared type", async () => {
      await expectFailure(upload(jpegKey, await png(64, 64)), "SIGNATURE_MISMATCH");
    });

    it("rejects corrupt bytes behind a valid signature", async () => {
      const photo = await jpeg(640, 480);
      await expectFailure(
        upload(jpegKey, photo.subarray(0, photo.length >> 1)),
        "INVALID_IMAGE"
      );
    });

    it("rejects an empty object", async () => {
      await expectFailure(upload(pngKey, Buffer.alloc(0)), "EMPTY_FILE");
    });

    it("rejects an object above 5 MiB by the event size, without a read", async () => {
      const original = upload(pngKey, Buffer.concat([await png(8, 8), Buffer.alloc(5 * 1024 * 1024)]));
      originals.fail("readObject", new Error("must not read"));
      await expectFailure(
        original,
        "FILE_TOO_LARGE",
        `FILE_TOO_LARGE: the file has ${original.size} bytes. The limit is 5242880 bytes.`
      );
    });

    it("stops reading an object that is larger than its event says", async () => {
      const original = upload(pngKey, Buffer.concat([await png(8, 8), Buffer.alloc(5 * 1024 * 1024)]));
      const outcome = await fn.handle(finalizedEvent(original, { data: { size: "100" } }));
      expect(outcome).toMatchObject({
        outcome: "failed",
        result: { failure: { code: "FILE_TOO_LARGE" } },
      });
      expect(catalog.keys()).toEqual([]);
    });

    it("rejects an image above 16 megapixels", async () => {
      await expectFailure(
        upload(pngKey, await flatPng(4001, 4000)),
        "DECODED_TOO_LARGE",
        "DECODED_TOO_LARGE: the image has 4001 x 4000 pixels. The limit is 16000000 pixels."
      );
    });

    it("rejects metadata that names another upload", async () => {
      await expectFailure(
        upload(jpegKey, await jpeg(64, 64), "image/jpeg", {
          upload_id: "imgup_other",
          product_id: jpegKey.product_id,
        }),
        "METADATA_MISMATCH"
      );
    });

    it("keeps a derivative with other bytes from an earlier attempt at the generation", async () => {
      const original = upload(jpegKey, await jpeg(640, 480));
      const key320 = derivativeKey(jpegKey.base, original.generation, 320);
      // An earlier attempt with another libvips build wrote other bytes.
      const earlier = catalog.put(key320, Buffer.from("RIFF-earlier-build-webp"), {
        contentType: "image/webp",
        metadata: {
          product_id: jpegKey.product_id,
          upload_id: jpegKey.upload_id,
          original_generation: original.generation,
        },
      });
      const outcome = await fn.handle(eventOf(original));
      expect(outcome.outcome).toBe("succeeded");
      const result = storedResult(resultKey(jpegKey.base, original.generation));
      if (result.status !== "succeeded") throw new Error("not succeeded");
      expect(result.derivatives[0]).toMatchObject({
        key: key320,
        generation: earlier.generation,
        size: earlier.size,
        md5_hash: earlier.md5Hash,
      });
      expect(catalog.content(key320)).toEqual(Buffer.from("RIFF-earlier-build-webp"));
      expect(logs).toContainEqual(
        expect.objectContaining({ severity: "WARNING", code: "DERIVATIVE_KEPT", key: original.key })
      );
    });

    it("rejects a derivative key that holds an object of another original", async () => {
      const original = upload(jpegKey, await jpeg(640, 480));
      catalog.put(derivativeKey(jpegKey.base, original.generation, 320), Buffer.from("x"), {
        contentType: "image/webp",
      });
      const outcome = await fn.handle(eventOf(original));
      expect(outcome).toMatchObject({
        outcome: "failed",
        result: { failure: { code: "DERIVATIVE_CONFLICT" } },
      });
      expect(catalog.content(derivativeKey(jpegKey.base, original.generation, 320))).toEqual(
        Buffer.from("x")
      );
    });
  });

  it("ends the retries of an event older than the age bound with a failed result", async () => {
    const original = upload(jpegKey, await jpeg(64, 64));
    clock = Date.parse("2026-11-30T14:04:14.885Z") + DEFAULT_MAX_IMAGE_EVENT_AGE_MS + 1;
    expect(await fn.handle(eventOf(original))).toMatchObject({
      outcome: "failed",
      result: { failure: { code: "EXPIRED" } },
    });
    expect(catalog.keys()).toEqual([]);
  });

  it.each([
    ["results", "getObject"],
    ["originals", "readObject"],
    ["catalog", "createObject"],
    ["results", "createObject"],
  ] as const)("asks for a redelivery when %s.%s fails", async (store, operation) => {
    const original = upload(jpegKey, await jpeg(64, 64));
    ({ originals, catalog, results })[store].fail(
      operation,
      Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:4443"), { code: "ECONNREFUSED" })
    );
    const error = await fn.handle(eventOf(original)).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RetryableImageError);
    expect(results.keys()).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ severity: "WARNING", outcome: "retry" });
    // The redelivery succeeds.
    expect((await fn.handle(eventOf(original))).outcome).toBe("succeeded");
  });

  it.each([
    [
      "an object of another bucket",
      (object: StoredObject) => finalizedEvent({ ...object, bucket: "b2b-product-catalog" }),
      "UNEXPECTED_BUCKET",
    ],
    [
      "a derivative key",
      (object: StoredObject) =>
        finalizedEvent({ ...object, key: derivativeKey(jpegKey.base, object.generation, 320) }),
      "NOT_AN_ORIGINAL",
    ],
    [
      "a malformed event",
      (object: StoredObject) => finalizedEvent(object, { data: { generation: "x" } }),
      "MALFORMED_EVENT",
    ],
  ])("ignores %s without a write", async (_name, make, code) => {
    const original = upload(jpegKey, await jpeg(64, 64));
    expect(await fn.handle(make(original))).toMatchObject({ outcome: "ignored", code });
    expect(catalog.keys()).toEqual([]);
    expect(results.keys()).toEqual([]);
    expect(logs).toEqual([expect.objectContaining({ outcome: "ignored", code, terminal: true })]);
  });
});
