import type sharpType from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  finalizedEvent,
  InMemoryObjectStore,
  jpeg,
  originalKeys,
} from "../../test/images.ts";
import { convertProductImage, ImageFailureCode, ImageRejection } from "./convert.ts";
import { createImageFunction, RetryableImageError, type ImageLogEntry } from "./function.ts";

/**
 * libvips reports an instance that runs out of a resource as an error of the
 * operation. The messages are the libvips texts of `vips_tracked_malloc`
 * (`libvips/iofuncs/memory.c`) and `vips_g_thread_new`
 * (`libvips/iofuncs/thread.c`), the libjpeg-turbo text of `JERR_OUT_OF_MEMORY`
 * (`jerror.h`), which libvips prefixes with `VipsJpeg`, and the libpng text of
 * a failed allocation (`pngmem.c`). No test machine can make libvips fail its
 * allocations on demand, so the sharp boundary throws them.
 */
const failure = vi.hoisted(() => ({
  step: undefined as "metadata" | "toBuffer" | undefined,
  error: undefined as Error | undefined,
}));

vi.mock("sharp", async (importOriginal) => {
  const actual = (await importOriginal<{ default: typeof sharpType }>()).default;
  const wrapped = new Proxy(actual, {
    apply(target, thisArg, args: Parameters<typeof sharpType>) {
      const instance = Reflect.apply(target, thisArg, args) as ReturnType<typeof sharpType>;
      const { step, error } = failure;
      if (step && error) {
        instance[step] = (() => Promise.reject(error)) as never;
      }
      return instance;
    },
  });
  return { default: wrapped };
});

const resourceErrors = [
  ["out of memory", "vips_tracked: out of memory --- size == 64MB"],
  [
    "a thread that does not start",
    "vips_g_thread_new: unable to create thread sink: Resource temporarily unavailable",
  ],
  ["out of JPEG decoder memory", "VipsJpeg: Insufficient memory (case 4)"],
  ["out of PNG decoder memory", "Insufficient memory"],
] as const;

const steps = ["metadata", "toBuffer"] as const;

const arm = (step: (typeof steps)[number], message: string) => {
  failure.step = step;
  failure.error = new Error(message);
};

afterEach(() => {
  failure.step = undefined;
  failure.error = undefined;
});

describe("convertProductImage with a decoder that runs out of a resource", () => {
  it.each(
    steps.flatMap((step) =>
      resourceErrors.map(([name, message]) => [step, name, message] as const)
    )
  )(
    "throws the %s error for %s, not a rejection",
    async (step, _name, message) => {
      const data = await jpeg(64, 64);
      arm(step, message);
      const error = await convertProductImage(data, "image/jpeg").catch(
        (thrown: unknown) => thrown
      );
      expect(error).not.toBeInstanceOf(ImageRejection);
      expect((error as Error).message).toBe(message);
    }
  );

  it("still rejects a decoder error of the input", async () => {
    const data = await jpeg(64, 64);
    arm("toBuffer", "VipsJpeg: Premature end of input file");
    const error = await convertProductImage(data, "image/jpeg").catch(
      (thrown: unknown) => thrown
    );
    expect(error).toBeInstanceOf(ImageRejection);
    expect((error as ImageRejection).code).toBe(ImageFailureCode.INVALID_IMAGE);
  });
});

describe("the image function with a decoder that runs out of memory", () => {
  const [fixture] = originalKeys.accepted;
  let originals: InMemoryObjectStore;
  let catalog: InMemoryObjectStore;
  let results: InMemoryObjectStore;
  let logs: ImageLogEntry[];

  beforeEach(() => {
    originals = new InMemoryObjectStore("b2b-product-originals");
    catalog = new InMemoryObjectStore("b2b-product-catalog");
    results = new InMemoryObjectStore("b2b-product-image-results");
    logs = [];
  });

  it("asks for a redelivery without a result, and the redelivery succeeds", async () => {
    const fn = createImageFunction({
      name: "image-unit",
      originals,
      catalog,
      results,
      logger: (entry) => logs.push(entry),
      now: () => Date.parse("2026-11-30T14:05:00.000Z"),
    });
    const original = originals.put(fixture!.key, await jpeg(640, 480), {
      contentType: fixture!.content_type,
      metadata: {
        upload_id: fixture!.upload_id,
        product_id: fixture!.product_id,
        expected_media_version: "1",
      },
    });
    const event = finalizedEvent(original, { time: "2026-11-30T14:04:14.885Z" });

    arm("toBuffer", "vips_tracked: out of memory --- size == 64MB");
    const error = await fn.handle(event).catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(RetryableImageError);
    expect((error as RetryableImageError).reason).toMatch(/^CONVERSION_ERROR/);
    expect(results.keys()).toEqual([]);
    expect(catalog.keys()).toEqual([]);
    expect(logs.at(-1)).toMatchObject({ severity: "WARNING", outcome: "retry" });

    failure.step = undefined;
    expect((await fn.handle(event)).outcome).toBe("succeeded");
  });
});
