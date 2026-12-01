import { createHash } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Stores of the Pub/Sub trigger (CMPE 48A task E4).
 *
 * `ProcessedEventStore` is the duplicate guard. It keys each logical effect
 * by the envelope's event ID, so a republished message with a new Pub/Sub
 * message ID is still a duplicate. A notification has one event ID for each
 * recipient (N1), so each recipient's effect has its own key. A delivery
 * first claims the event for a lease, runs the handler and then completes
 * the event. A delivery that fails releases the claim, so a retry can run.
 * A delivery that stops keeps the claim until the lease ends.
 *
 * `RejectionStore` keeps one record of each terminal outcome, so a reviewer
 * can tell a terminal failure from a retry without the logs.
 *
 * The in-memory and file adapters below are test adapters. The file adapter
 * keeps state across a restart of one process, but it is not safe for two
 * processes at once. Tasks N3 and Q2 add durable stores with conditional
 * writes, for example Cloud Storage generation preconditions.
 */

export type EventReceipt = {
  event_id: string;
  /** The Pub/Sub message whose delivery processed the event. */
  message_id?: string;
  processed_at: string;
  /** Plain values that the handler returns, for example a provider ID. */
  result?: Record<string, string>;
};

export type ClaimResult =
  | { state: "claimed" }
  | { state: "processed"; receipt: EventReceipt }
  /** Another delivery holds a live claim until `until` (ms since epoch). */
  | { state: "busy"; until: number };

export interface ProcessedEventStore {
  /**
   * Claim the event for one delivery. A processed event is never claimed.
   * A claim whose lease ended can be taken by another delivery.
   */
  claim(
    eventId: string,
    input: { token: string; now: number; leaseMs: number }
  ): Promise<ClaimResult>;
  /**
   * Record the event as processed. It returns false when the event was
   * already processed, for example by a delivery that took an ended claim.
   */
  complete(eventId: string, receipt: EventReceipt): Promise<boolean>;
  /** End the claim of `token` without a receipt, so a retry can run. */
  release(eventId: string, token: string): Promise<void>;
}

export type RejectionRecord = {
  function: string;
  /** The event ID, when the message has a valid one. */
  event_id?: string;
  message_id?: string;
  code: string;
  /** `<CODE>: <redacted detail>`. */
  reason: string;
  rejected_at: string;
};

export interface RejectionStore {
  record(rejection: RejectionRecord): Promise<void>;
}

type EventState =
  | { state: "claimed"; token: string; until: number }
  | { state: "processed"; receipt: EventReceipt };

const decide = (
  current: EventState | undefined,
  token: string,
  now: number,
  leaseMs: number
): { result: ClaimResult; next?: EventState } => {
  if (current?.state === "processed") {
    return { result: { state: "processed", receipt: current.receipt } };
  }
  if (current?.state === "claimed" && current.until > now) {
    return { result: { state: "busy", until: current.until } };
  }
  return {
    result: { state: "claimed" },
    next: { state: "claimed", token, until: now + leaseMs },
  };
};

/** One process only. State ends with the process. */
export class InMemoryProcessedEventStore implements ProcessedEventStore {
  private readonly events = new Map<string, EventState>();

  async claim(
    eventId: string,
    { token, now, leaseMs }: { token: string; now: number; leaseMs: number }
  ): Promise<ClaimResult> {
    const { result, next } = decide(this.events.get(eventId), token, now, leaseMs);
    if (next) this.events.set(eventId, next);
    return result;
  }

  async complete(eventId: string, receipt: EventReceipt): Promise<boolean> {
    if (this.events.get(eventId)?.state === "processed") return false;
    this.events.set(eventId, { state: "processed", receipt });
    return true;
  }

  async release(eventId: string, token: string): Promise<void> {
    const current = this.events.get(eventId);
    if (current?.state === "claimed" && current.token === token) {
      this.events.delete(eventId);
    }
  }

  receipts(): EventReceipt[] {
    return [...this.events.values()].flatMap((entry) =>
      entry.state === "processed" ? [entry.receipt] : []
    );
  }
}

/** Runs the operations of one store one at a time. */
class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.tail.then(task, task);
    this.tail = result.catch(() => undefined);
    return result;
  }
}

/**
 * One JSON file for each event under `directory`. The file name is a hash of
 * the event ID, and each write replaces the file with a rename. One process
 * only: the lock is in memory.
 */
export class FileProcessedEventStore implements ProcessedEventStore {
  private readonly mutex = new Mutex();
  private readonly directory: string;

  constructor(directory: string) {
    this.directory = directory;
  }

  private path(eventId: string) {
    const name = createHash("sha256").update(eventId).digest("hex").slice(0, 40);
    return join(this.directory, `${name}.json`);
  }

  private async read(eventId: string): Promise<EventState | undefined> {
    try {
      return JSON.parse(await readFile(this.path(eventId), "utf8")) as EventState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }

  private async write(eventId: string, state: EventState) {
    await mkdir(this.directory, { recursive: true });
    const target = this.path(eventId);
    const temporary = `${target}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(state), "utf8");
    await rename(temporary, target);
  }

  claim(
    eventId: string,
    { token, now, leaseMs }: { token: string; now: number; leaseMs: number }
  ): Promise<ClaimResult> {
    return this.mutex.run(async () => {
      const { result, next } = decide(await this.read(eventId), token, now, leaseMs);
      if (next) await this.write(eventId, next);
      return result;
    });
  }

  complete(eventId: string, receipt: EventReceipt): Promise<boolean> {
    return this.mutex.run(async () => {
      if ((await this.read(eventId))?.state === "processed") return false;
      await this.write(eventId, { state: "processed", receipt });
      return true;
    });
  }

  release(eventId: string, token: string): Promise<void> {
    return this.mutex.run(async () => {
      const current = await this.read(eventId);
      if (current?.state === "claimed" && current.token === token) {
        await rm(this.path(eventId), { force: true });
      }
    });
  }
}

/**
 * A guard that never reports a duplicate: every delivery runs the handler.
 * A function uses it when its effect is its own duplicate guard, for
 * example a create-once object in Cloud Storage, so the guard holds across
 * function instances. A duplicate then logs the outcome `processed`.
 */
export const everyDeliveryRuns: ProcessedEventStore = {
  async claim() {
    return { state: "claimed" };
  },
  async complete() {
    return true;
  },
  async release() {},
};

export class InMemoryRejectionStore implements RejectionStore {
  readonly records: RejectionRecord[] = [];

  async record(rejection: RejectionRecord): Promise<void> {
    this.records.push(rejection);
  }
}

/** Appends one JSON line for each terminal outcome. */
export class FileRejectionStore implements RejectionStore {
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  async record(rejection: RejectionRecord): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await appendFile(this.file, `${JSON.stringify(rejection)}\n`, "utf8");
  }
}
