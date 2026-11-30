import {
  PriceListSchedulePassDependencies,
  PriceListScheduleWindow,
  runPriceListSchedulePass,
} from "../price-list-schedule-pass";

/** Fake dependencies that record each call of one pass. */
class FakeSchedule {
  now = new Date("2026-11-30T12:00:00.000Z");
  checkpoint: Date | null = null;
  priceListIds: string[] = [];
  productIds: string[] = [];
  windows: PriceListScheduleWindow[] = [];
  lookups: string[][] = [];
  refreshed: string[][] = [];
  failRefresh = false;

  dependencies(): PriceListSchedulePassDependencies {
    return {
      now: async () => this.now,
      loadCheckpoint: async () => this.checkpoint,
      saveCheckpoint: async (checkedUntil) => {
        this.checkpoint = checkedUntil;
      },
      listPriceListsInWindow: async (window) => {
        this.windows.push(window);
        return this.priceListIds;
      },
      productIdsForPriceLists: async (ids) => {
        this.lookups.push(ids);
        return this.productIds;
      },
      refreshProducts: async (ids) => {
        if (this.failRefresh) {
          throw new Error("search provider unavailable");
        }
        this.refreshed.push(ids);
      },
    };
  }
}

const productIds = (count: number) =>
  Array.from({ length: count }, (_, index) => `prod_${index}`);

describe("runPriceListSchedulePass", () => {
  it("checks every date before the first pass and saves the pass time", async () => {
    const schedule = new FakeSchedule();
    schedule.priceListIds = ["plist_1"];
    schedule.productIds = ["prod_1", "prod_2"];

    const result = await runPriceListSchedulePass(schedule.dependencies());

    expect(schedule.windows).toEqual([{ from: null, until: schedule.now }]);
    expect(schedule.lookups).toEqual([["plist_1"]]);
    expect(schedule.refreshed).toEqual([["prod_1", "prod_2"]]);
    expect(schedule.checkpoint).toEqual(schedule.now);
    expect(result).toEqual({
      from: null,
      until: schedule.now,
      price_list_ids: ["plist_1"],
      product_ids: ["prod_1", "prod_2"],
      advanced: true,
    });
  });

  it("starts the window at the checkpoint of the previous pass", async () => {
    const schedule = new FakeSchedule();
    const previous = new Date("2026-11-30T11:59:00.000Z");
    schedule.checkpoint = previous;

    await runPriceListSchedulePass(schedule.dependencies());

    expect(schedule.windows).toEqual([{ from: previous, until: schedule.now }]);
    expect(schedule.checkpoint).toEqual(schedule.now);
  });

  it("refreshes the products in batches", async () => {
    const schedule = new FakeSchedule();
    schedule.priceListIds = ["plist_1", "plist_2"];
    schedule.productIds = productIds(250);

    await runPriceListSchedulePass(schedule.dependencies(), { batchSize: 100 });

    expect(schedule.refreshed.map((batch) => batch.length)).toEqual([
      100, 100, 50,
    ]);
    expect(schedule.refreshed.flat()).toEqual(schedule.productIds);
  });

  it("saves the checkpoint without a lookup when no price list starts or ends", async () => {
    const schedule = new FakeSchedule();

    const result = await runPriceListSchedulePass(schedule.dependencies());

    expect(schedule.lookups).toEqual([]);
    expect(schedule.refreshed).toEqual([]);
    expect(schedule.checkpoint).toEqual(schedule.now);
    expect(result.advanced).toBe(true);
  });

  it("keeps the checkpoint when a refresh fails", async () => {
    const schedule = new FakeSchedule();
    const previous = new Date("2026-11-30T11:59:00.000Z");
    schedule.checkpoint = previous;
    schedule.priceListIds = ["plist_1"];
    schedule.productIds = ["prod_1"];
    schedule.failRefresh = true;

    await expect(
      runPriceListSchedulePass(schedule.dependencies())
    ).rejects.toThrow("search provider unavailable");

    expect(schedule.checkpoint).toEqual(previous);
  });

  it("does nothing when the database time is not after the checkpoint", async () => {
    const schedule = new FakeSchedule();
    schedule.checkpoint = new Date("2026-11-30T12:00:01.000Z");
    schedule.priceListIds = ["plist_1"];

    const result = await runPriceListSchedulePass(schedule.dependencies());

    expect(schedule.windows).toEqual([]);
    expect(schedule.refreshed).toEqual([]);
    expect(schedule.checkpoint).toEqual(new Date("2026-11-30T12:00:01.000Z"));
    expect(result).toEqual(
      expect.objectContaining({ advanced: false, price_list_ids: [] })
    );
  });
});
