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
