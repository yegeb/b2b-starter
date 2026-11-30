import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import refreshPriceListScheduleSearchJob, {
  config,
  isPriceListScheduleSearchJobEnabled,
  PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV,
  PRICE_LIST_SCHEDULE_SEARCH_LOCK_KEY,
} from "../../../jobs/refresh-price-list-schedule-search";
import { refreshPriceListScheduleSearch } from "../refresh-price-list-schedule";

jest.mock("../refresh-price-list-schedule", () => ({
  refreshPriceListScheduleSearch: jest.fn(),
}));

const runPass = refreshPriceListScheduleSearch as jest.MockedFunction<
  typeof refreshPriceListScheduleSearch
>;

/** A container with a lock that is free or held by another pass. */
const fakeContainer = ({ lockHeld = false } = {}) => {
  const logger = { info: jest.fn() };
  const locking = {
    execute: jest.fn(
      async (_key: string, job: () => Promise<unknown>, _options: unknown) => {
        if (lockHeld) {
          throw new Error("Timed-out acquiring lock.");
        }
        return job();
      }
    ),
  };
  const resolve = jest.fn((key: string) => {
    if (key === Modules.LOCKING) {
      return locking;
    }
    if (key === ContainerRegistrationKeys.LOGGER) {
      return logger;
    }
    throw new Error(`Unexpected resolve: ${key}`);
  });

  return {
    container: { resolve } as unknown as MedusaContainer,
    resolve,
    locking,
    logger,
  };
};

describe("refresh-price-list-schedule-search job", () => {
  const previousEnv = process.env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV];

  beforeEach(() => {
    runPass.mockReset();
    delete process.env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV];
  });

  afterAll(() => {
    if (previousEnv === undefined) {
      delete process.env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV];
    } else {
      process.env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV] = previousEnv;
    }
  });

  it("runs every minute", () => {
    expect(config).toEqual({
      name: "refresh-price-list-schedule-search",
      schedule: "* * * * *",
    });
  });

  it("is on unless the variable is off", () => {
    expect(isPriceListScheduleSearchJobEnabled({})).toBe(true);
    expect(
      isPriceListScheduleSearchJobEnabled({
        [PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV]: "on",
      })
    ).toBe(true);
    expect(
      isPriceListScheduleSearchJobEnabled({
        [PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV]: " off ",
      })
    ).toBe(false);
  });

  it("runs no pass when the variable is off", async () => {
    process.env[PRICE_LIST_SCHEDULE_SEARCH_JOB_ENV] = "off";
    const { container, resolve } = fakeContainer();

    await refreshPriceListScheduleSearchJob(container);

    expect(resolve).not.toHaveBeenCalled();
    expect(runPass).not.toHaveBeenCalled();
  });

  it("runs one pass under the lock", async () => {
    runPass.mockResolvedValue(undefined);
    const { container, locking } = fakeContainer();

    await refreshPriceListScheduleSearchJob(container);

    expect(locking.execute).toHaveBeenCalledWith(
      PRICE_LIST_SCHEDULE_SEARCH_LOCK_KEY,
      expect.any(Function),
      { timeout: 1 }
    );
    expect(runPass).toHaveBeenCalledWith(container);
  });

  it("reports a lock acquisition timeout", async () => {
    const { container } = fakeContainer({ lockHeld: true });

    await expect(refreshPriceListScheduleSearchJob(container)).rejects.toThrow(
      "Timed-out acquiring lock."
    );

    expect(runPass).not.toHaveBeenCalled();
  });

  it("reports a lock provider failure before the pass starts", async () => {
    const { container, locking } = fakeContainer();
    locking.execute.mockRejectedValueOnce(new Error("Redis unavailable"));

    await expect(refreshPriceListScheduleSearchJob(container)).rejects.toThrow(
      "Redis unavailable"
    );
    expect(runPass).not.toHaveBeenCalled();
  });

  it("fails when the pass fails, so the next run repeats it", async () => {
    runPass.mockRejectedValue(new Error("search provider unavailable"));
    const { container } = fakeContainer();

    await expect(refreshPriceListScheduleSearchJob(container)).rejects.toThrow(
      "search provider unavailable"
    );
  });
});
