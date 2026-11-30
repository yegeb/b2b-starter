import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  FileProcessedEventStore,
  FileRejectionStore,
  InMemoryProcessedEventStore,
  type ProcessedEventStore,
} from "./stores.ts";

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "e4-stores-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

const receipt = (eventId: string) => ({
  event_id: eventId,
  message_id: "m1",
  processed_at: "2026-11-30T09:00:00.000Z",
});

describe.each([
  ["in memory", () => new InMemoryProcessedEventStore()],
  ["file", () => new FileProcessedEventStore(join(directory, "receipts"))],
] as [string, () => ProcessedEventStore][])(
  "%s processed event store",
  (_name, create) => {
    it("claims an event once, completes it and then reports it processed", async () => {
      const store = create();
      const lease = { now: 1_000, leaseMs: 100 };
      await expect(store.claim("e1", { token: "a", ...lease })).resolves.toEqual({
        state: "claimed",
      });
      await expect(store.claim("e1", { token: "b", ...lease })).resolves.toEqual({
        state: "busy",
        until: 1_100,
      });
      await expect(store.complete("e1", receipt("e1"))).resolves.toBe(true);
      await expect(store.complete("e1", receipt("e1"))).resolves.toBe(false);
      await expect(
        store.claim("e1", { token: "c", now: 99_999, leaseMs: 100 })
      ).resolves.toEqual({ state: "processed", receipt: receipt("e1") });
    });

    it("lets a retry claim after a release or after the lease ends", async () => {
      const store = create();
      await store.claim("e2", { token: "a", now: 0, leaseMs: 100 });
      // Only the owner of the claim releases it.
      await store.release("e2", "other");
      await expect(
        store.claim("e2", { token: "b", now: 50, leaseMs: 100 })
      ).resolves.toEqual({ state: "busy", until: 100 });
      await store.release("e2", "a");
      await expect(
        store.claim("e2", { token: "b", now: 50, leaseMs: 100 })
      ).resolves.toEqual({ state: "claimed" });
      // The claim of b ends at 150, so c takes it over.
      await expect(
        store.claim("e2", { token: "c", now: 150, leaseMs: 100 })
      ).resolves.toEqual({ state: "claimed" });
      await store.release("e2", "b");
      await expect(
        store.claim("e2", { token: "d", now: 160, leaseMs: 100 })
      ).resolves.toEqual({ state: "busy", until: 250 });
    });

    it("gives one of two concurrent claims the event", async () => {
      const store = create();
      const results = await Promise.all(
        ["a", "b", "c"].map((token) =>
          store.claim("e3", { token, now: 0, leaseMs: 1_000 })
        )
      );
      expect(results.filter((result) => result.state === "claimed")).toHaveLength(1);
      expect(results.filter((result) => result.state === "busy")).toHaveLength(2);
    });
  }
);

describe("file stores", () => {
  it("keep receipts across a new store instance, as after a process restart", async () => {
    const path = join(directory, "receipts");
    await new FileProcessedEventStore(path).claim("e4", {
      token: "a",
      now: 0,
      leaseMs: 10,
    });
    await new FileProcessedEventStore(path).complete("e4", receipt("e4"));
    await expect(
      new FileProcessedEventStore(path).claim("e4", {
        token: "b",
        now: 0,
        leaseMs: 10,
      })
    ).resolves.toEqual({ state: "processed", receipt: receipt("e4") });
  });

  it("append one JSON line for each rejection", async () => {
    const file = join(directory, "rejections", "rejections.jsonl");
    const store = new FileRejectionStore(file);
    const record = {
      function: "f",
      message_id: "m1",
      code: "MALFORMED_JSON",
      reason: "MALFORMED_JSON: the message data is not JSON (3 bytes)",
      rejected_at: "2026-11-30T09:00:00.000Z",
    };
    await store.record(record);
    await store.record({ ...record, message_id: "m2" });
    const lines = (await readFile(file, "utf8")).trim().split("\n");
    expect(lines.map((line) => JSON.parse(line).message_id)).toEqual(["m1", "m2"]);
  });
});
