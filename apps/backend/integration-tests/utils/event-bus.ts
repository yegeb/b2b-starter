import { setTimeout as sleep } from "node:timers/promises";
import type { MedusaContainer } from "@medusajs/framework/types";
import { MedusaError, Modules } from "@medusajs/framework/utils";

// The BullMQ states of a job that the worker has not finished. A failed
// attempt with retries left goes to `delayed` until its backoff ends.
const UNFINISHED_JOB_STATES = [
  "active",
  "waiting",
  "prioritized",
  "delayed",
  "paused",
  "waiting-children",
] as const;

type EventQueue = {
  getJobCounts: (...states: string[]) => Promise<Record<string, number>>;
};

/**
 * Waits until the Redis event bus has no unfinished jobs, retries included.
 *
 * The Redis event bus runs the subscribers of an event after `emit` returns.
 * The test runner copies the database to a template in the first
 * `beforeEach` and closes the other connections to do it. A subscriber that
 * still runs a query then fails, and BullMQ runs it again after a backoff.
 * That retry also goes to the subscribers that the test added in the
 * meantime, because they have not received the event yet. Call this at the
 * end of `beforeAll`, after the seed, so that no seed event reaches a test.
 */
export const waitForRedisEventBusIdle = async (
  container: MedusaContainer,
  { timeoutMs = 30_000, intervalMs = 50 } = {}
): Promise<void> => {
  // RedisEventBusService keeps its BullMQ queue in `queue_`. The module has
  // no public method that reports unfinished jobs.
  const queue = (
    container.resolve(Modules.EVENT_BUS) as unknown as { queue_?: EventQueue }
  ).queue_;
  if (typeof queue?.getJobCounts !== "function") {
    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      "The event bus has no BullMQ queue: use the Redis event bus or update this helper"
    );
  }

  const deadline = Date.now() + timeoutMs;
  let counts: Record<string, number> = {};
  // Two empty reads in a row: a subscriber can emit a new event, which adds
  // a job, after the first read.
  let emptyReads = 0;
  while (Date.now() < deadline) {
    counts = await queue.getJobCounts(...UNFINISHED_JOB_STATES);
    const unfinished = UNFINISHED_JOB_STATES.reduce(
      (sum, state) => sum + (counts[state] ?? 0),
      0
    );
    emptyReads = unfinished === 0 ? emptyReads + 1 : 0;
    if (emptyReads === 2) {
      return;
    }
    await sleep(intervalMs);
  }

  throw new MedusaError(
    MedusaError.Types.UNEXPECTED_STATE,
    `The Redis event bus still had unfinished jobs after ${timeoutMs} ms: ${JSON.stringify(counts)}`
  );
};
