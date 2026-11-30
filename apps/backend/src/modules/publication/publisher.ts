import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { MedusaError } from "@medusajs/framework/utils";
import { publicationEnvelopeProblem } from "./envelopes";
import { failureReason, PublicationFailureCode } from "./failures";
import {
  assertRetryPolicy,
  classifyPublishError,
  describePublishError,
  retryDelayMs,
  type RetryPolicy,
} from "./retry";
import type {
  ClaimedPublicationIntent,
  ClaimPublicationIntentsInput,
} from "./outbox-store";
import { publicationMessage, type PublicationTransport } from "./transport";

/**
 * Worker publisher (CMPE 48A task E3).
 *
 * One claim cycle:
 *
 * 1. Claim up to `batchSize` due `pending` rows for one lease. The claim
 *    commits before any publish starts.
 * 2. Publish each envelope to its topic and wait for the acknowledgement.
 * 3. After the acknowledgement, mark the row `published` with the message ID.
 *    After a failed publish, store the next attempt time and end the claim.
 *
 * Terminal failures (task E4). Before step 2 the publisher checks the row
 * against the version 1 contract and the 128 KiB cap. A row that fails the
 * check, a permanent Pub/Sub error and a failed attempt at the end of the
 * attempt budget set the terminal `failed` status with a redacted reason. No
 * publisher claims a `failed` row, and the other rows of the cycle continue.
 *
 * A publisher that stops between 2 and 3 leaves its claim. When the lease
 * ends, a publisher claims the row again and publishes the envelope again
 * with the same business event ID. Consumers deduplicate on that ID.
 *
 * `start` runs one cycle at once and then one cycle each poll interval, so a
 * restarted worker publishes the `pending` rows that it finds, and later the
 * rows whose retry time or lease ends. Cycles of one publisher never overlap.
 * Concurrent publishers take disjoint rows (see `claimPublicationIntents`).
 */

export interface PublicationIntentStore {
  claimPublicationIntents(
    input: ClaimPublicationIntentsInput
  ): Promise<ClaimedPublicationIntent[]>;
  markPublicationIntentPublished(
    id: string,
    messageId: string
  ): Promise<boolean>;
  schedulePublicationIntentRetry(
    id: string,
    input: { owner: string; delayMs: number; error: string }
  ): Promise<boolean>;
  failPublicationIntent(
    id: string,
    input: { owner: string; reason: string }
  ): Promise<boolean>;
}

export type PublisherLogger = {
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
};

export type PublicationPublisherOptions = {
  /** A unique name of this publisher. Default: host, process and a random part. */
  owner?: string;
  /** The outbox table of the store, for the start and stop log lines. */
  store?: string;
  batchSize: number;
  leaseMs: number;
  pollIntervalMs: number;
  retry: RetryPolicy;
  /**
   * The attempt budget of one row. A failed attempt that reaches it is
   * terminal. Claims count attempts, so a lease that ends uses one too.
   */
  maxAttempts: number;
  /** The jitter source, in [0, 1). */
  random?: () => number;
};

export type PublishCycleResult = {
  claimed: number;
  published: number;
  /** Failed publishes that got a retry time. */
  retried: number;
  /** Rows that got the terminal `failed` status. */
  failed: number;
  /**
   * Failed publishes whose retry time or terminal status was not stored. The
   * row is due again when the lease ends, or another publisher holds it.
   */
  unscheduled: number;
  /** Acknowledged publishes whose mark failed. The lease end republishes them. */
  unmarked: number;
};

const EMPTY_CYCLE: PublishCycleResult = {
  claimed: 0,
  published: 0,
  retried: 0,
  failed: 0,
  unscheduled: 0,
  unmarked: 0,
};

const addCycles = (
  a: PublishCycleResult,
  b: PublishCycleResult
): PublishCycleResult => ({
  claimed: a.claimed + b.claimed,
  published: a.published + b.published,
  retried: a.retried + b.retried,
  failed: a.failed + b.failed,
  unscheduled: a.unscheduled + b.unscheduled,
  unmarked: a.unmarked + b.unmarked,
});

export const defaultPublisherOwner = () =>
  `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

export class PublicationPublisher {
  readonly owner: string;
  private readonly options: Required<
    Omit<PublicationPublisherOptions, "owner" | "store">
  >;
  private readonly storeLabel: string;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<PublishCycleResult> | undefined;
  private started = false;
  /** Each start opens a new loop. A stop or a later start ends the old one. */
  private loop = 0;

  constructor(
    private readonly deps: {
      store: PublicationIntentStore;
      transport: PublicationTransport;
      logger: PublisherLogger;
    },
    options: PublicationPublisherOptions
  ) {
    for (const name of [
      "batchSize",
      "leaseMs",
      "pollIntervalMs",
      "maxAttempts",
    ] as const) {
      if (!Number.isSafeInteger(options[name]) || options[name] < 1) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `${name} must be a positive integer`
        );
      }
    }
    this.owner = options.owner ?? defaultPublisherOwner();
    this.storeLabel = options.store ? ` store=${options.store}` : "";
    this.options = {
      batchSize: options.batchSize,
      leaseMs: options.leaseMs,
      pollIntervalMs: options.pollIntervalMs,
      retry: assertRetryPolicy(options.retry),
      maxAttempts: options.maxAttempts,
      random: options.random ?? Math.random,
    };
  }

  get isStarted() {
    return this.started;
  }

  /** Run one claim cycle. */
  async publishOnce(): Promise<PublishCycleResult> {
    const rows = await this.deps.store.claimPublicationIntents({
      owner: this.owner,
      limit: this.options.batchSize,
      leaseMs: this.options.leaseMs,
    });
    if (!rows.length) {
      return EMPTY_CYCLE;
    }
    // One row never stops the others. A row whose settle throws keeps its
    // claim until the lease ends.
    const outcomes = (
      await Promise.allSettled(rows.map((row) => this.settle(row)))
    ).map((settled, index) => {
      if (settled.status === "fulfilled") {
        return settled.value;
      }
      this.deps.logger.error(
        `Publication settle failed event_id=${
          rows[index].event_id
        }: ${describePublishError(settled.reason)}`,
        settled.reason
      );
      return "unscheduled" as const;
    });
    return {
      claimed: rows.length,
      published: outcomes.filter((outcome) => outcome === "published").length,
      retried: outcomes.filter((outcome) => outcome === "retried").length,
      failed: outcomes.filter((outcome) => outcome === "failed").length,
      unscheduled: outcomes.filter((outcome) => outcome === "unscheduled")
        .length,
      unmarked: outcomes.filter((outcome) => outcome === "unmarked").length,
    };
  }

  /** Run claim cycles until a cycle claims less than a full batch. */
  async drain(): Promise<PublishCycleResult> {
    return this.drainWhile(() => true);
  }

  private async drainWhile(
    proceed: () => boolean
  ): Promise<PublishCycleResult> {
    let total = EMPTY_CYCLE;
    for (;;) {
      const cycle = await this.publishOnce();
      total = addCycles(total, cycle);
      if (cycle.claimed < this.options.batchSize || !proceed()) {
        return total;
      }
    }
  }

  /** Drain at once, then drain once per poll interval until `stop`. */
  start(): void {
    if (this.started) {
      return;
    }
    this.started = true;
    const loop = ++this.loop;
    this.deps.logger.info(
      `Publication publisher started owner=${this.owner} batch=${this.options.batchSize} ` +
        `lease_ms=${this.options.leaseMs} poll_ms=${this.options.pollIntervalMs} ` +
        `max_attempts=${this.options.maxAttempts}${this.storeLabel}`
    );
    this.tick(loop);
  }

  /**
   * Stop polling and wait for the running cycle to settle. A drain of a long
   * backlog ends after its current batch.
   */
  async stop(): Promise<void> {
    if (!this.started) {
      return;
    }
    this.started = false;
    this.loop += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
    await this.running?.catch(() => undefined);
    this.deps.logger.info(
      `Publication publisher stopped owner=${this.owner}${this.storeLabel}`
    );
  }

  private tick(loop: number) {
    this.timer = undefined;
    const previous = this.running;
    const current = (async () => {
      // A cycle of an earlier loop can still run after a quick restart.
      await previous?.catch(() => undefined);
      return loop === this.loop
        ? this.drainWhile(() => loop === this.loop)
        : EMPTY_CYCLE;
    })();
    this.running = current;
    current
      .catch((error) => {
        this.deps.logger.error(
          `Publication claim cycle failed owner=${
            this.owner
          }: ${describePublishError(error)}`,
          error
        );
        return EMPTY_CYCLE;
      })
      .finally(() => {
        if (this.running === current) {
          this.running = undefined;
        }
        if (loop === this.loop) {
          this.timer = setTimeout(
            () => this.tick(loop),
            this.options.pollIntervalMs
          );
          this.timer.unref();
        }
      });
  }

  private async settle(
    row: ClaimedPublicationIntent
  ): Promise<"published" | "retried" | "failed" | "unscheduled" | "unmarked"> {
    const { logger, store, transport } = this.deps;
    const at = `event_id=${row.event_id} topic=${row.topic} attempts=${row.attempts}`;

    // Check the exact data before the message is built: a row can hold any
    // JSON, also null.
    const invalid = publicationEnvelopeProblem(
      row,
      Buffer.from(JSON.stringify(row.envelope ?? null), "utf8")
    );
    if (invalid) {
      return this.fail(row, invalid.code, invalid.reason, at);
    }
    const message = publicationMessage(row);

    let messageId: string;
    try {
      messageId = await transport.publish(message);
    } catch (error) {
      const { code, category } = classifyPublishError(error);
      const description = describePublishError(error);
      if (category === "permanent") {
        return this.fail(row, code, description, at);
      }
      if (row.attempts >= this.options.maxAttempts) {
        return this.fail(
          row,
          PublicationFailureCode.ATTEMPTS_EXHAUSTED,
          failureReason(
            PublicationFailureCode.ATTEMPTS_EXHAUSTED,
            `attempt ${row.attempts} of ${this.options.maxAttempts} failed with ${description}`
          ),
          at
        );
      }
      const delayMs = retryDelayMs(
        row.attempts,
        this.options.retry,
        this.options.random
      );
      const failed = `Publication publish failed ${at} code=${code} category=${category}`;
      let scheduled: boolean;
      try {
        scheduled = await store.schedulePublicationIntentRetry(row.id, {
          owner: this.owner,
          delayMs,
          error: description,
        });
      } catch (storeError) {
        // The claim stays until the lease ends. Then the row is due again.
        logger.error(
          `${failed} retry_not_stored: ${describePublishError(storeError)}`,
          storeError
        );
        return "unscheduled";
      }
      if (!scheduled) {
        logger.warn(`${failed} retry_not_stored: claim lost`);
        return "unscheduled";
      }
      logger.warn(`${failed} retry_in_ms=${delayMs}`);
      return "retried";
    }

    try {
      await store.markPublicationIntentPublished(row.id, messageId);
    } catch (error) {
      // The topic has the message. The row stays claimed until the lease
      // ends, and then a publisher sends it again with the same event ID.
      logger.error(
        `Publication acknowledged but not marked ${at} message_id=${messageId}: ${describePublishError(
          error
        )}`,
        error
      );
      return "unmarked";
    }
    logger.info(`Publication published ${at} message_id=${messageId}`);
    return "published";
  }

  /** Store the terminal `failed` status. The reason is already redacted. */
  private async fail(
    row: ClaimedPublicationIntent,
    code: string,
    reason: string,
    at: string
  ): Promise<"failed" | "unscheduled"> {
    const { logger, store } = this.deps;
    const failed = `Publication failed terminally ${at} code=${code} reason=${JSON.stringify(
      reason
    )}`;
    let stored: boolean;
    try {
      stored = await store.failPublicationIntent(row.id, {
        owner: this.owner,
        reason,
      });
    } catch (storeError) {
      // The claim stays until the lease ends. The next claim checks the row
      // again and reaches the same outcome.
      logger.error(
        `${failed} status_not_stored: ${describePublishError(storeError)}`,
        storeError
      );
      return "unscheduled";
    }
    if (!stored) {
      logger.warn(`${failed} status_not_stored: claim lost`);
      return "unscheduled";
    }
    logger.error(failed);
    return "failed";
  }
}
