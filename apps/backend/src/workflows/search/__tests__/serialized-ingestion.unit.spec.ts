import type { MedusaContainer } from "@medusajs/framework/types";
import { Modules } from "@medusajs/framework/utils";
import { ingestProductSearchEvent } from "../../../search/helpers/serialized-ingestion";

it("serializes a scheduled snapshot and a later price event", async () => {
  let releaseRead!: () => void;
  let announceRead!: () => void;
  const readStarted = new Promise<void>((resolve) => { announceRead = resolve; });
  const readPaused = new Promise<void>((resolve) => { releaseRead = resolve; });
  let price = 60;
  let indexed = 0;
  let queue = Promise.resolve();
  let reads = 0;
  const search = {
    ingest: jest.fn(async () => {
      const snapshot = price;
      if (++reads === 1) {
        announceRead();
        await readPaused;
      }
      indexed = snapshot;
      return [];
    }),
  };
  const locking = {
    execute: (_key: string, job: () => Promise<unknown>) => {
      const result = queue.then(job);
      queue = result.then(() => undefined);
      return result;
    },
  };
  const container = {
    resolve: (key: string) => key === Modules.SEARCH ? search : locking,
  } as unknown as MedusaContainer;

  const scheduled = ingestProductSearchEvent(container, {
    name: "product.updated", data: [{ id: "product" }],
  });
  await readStarted;
  price = 50;
  const event = ingestProductSearchEvent(container, {
    name: "price-list.updated", data: { id: "list" },
  });
  releaseRead();
  await Promise.all([scheduled, event]);
  expect(indexed).toBe(50);
});

it("propagates a lock provider failure", async () => {
  const search = { ingest: jest.fn() };
  const locking = { execute: jest.fn().mockRejectedValue(new Error("Redis unavailable")) };
  const container = {
    resolve: (key: string) => key === Modules.SEARCH ? search : locking,
  } as unknown as MedusaContainer;

  await expect(ingestProductSearchEvent(container, {
    name: "product.updated", data: { id: "product" },
  })).rejects.toThrow("Redis unavailable");
  expect(search.ingest).not.toHaveBeenCalled();
});

it("ingests queued events after a lock is held for over 30 seconds", async () => {
  jest.useFakeTimers();
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let queue = Promise.resolve();
  const locking = {
    execute: (_key: string, job: () => Promise<unknown>, options: { timeout: number }) => {
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("Timed-out acquiring lock.")), options.timeout * 1000);
      });
      const result = Promise.race([queue, timeout]).then(() => {
        clearTimeout(timer);
        return job();
      });
      queue = result.then(() => undefined, () => undefined);
      return result;
    },
  };
  const search = {
    ingest: jest.fn()
      .mockImplementationOnce(async () => { await held; return []; })
      .mockResolvedValue([]),
  };
  const container = {
    resolve: (key: string) => key === Modules.SEARCH ? search : locking,
  } as unknown as MedusaContainer;

  try {
    const results = Promise.allSettled([
      ingestProductSearchEvent(container, { name: "product.updated", data: { id: "first" } }),
      ingestProductSearchEvent(container, { name: "product.created", data: { id: "second" } }),
      ingestProductSearchEvent(container, { name: "price-list.updated", data: { id: "third" } }),
    ]);
    await jest.advanceTimersByTimeAsync(31_000);
    release();
    expect((await results).map((result) => result.status)).toEqual([
      "fulfilled", "fulfilled", "fulfilled",
    ]);
    expect(search.ingest).toHaveBeenCalledTimes(3);
  } finally {
    release();
    jest.useRealTimers();
  }
});
