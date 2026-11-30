import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { ILockingModule } from "@medusajs/framework/types";
import { MedusaError, Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";

/**
 * The draft order lock of a quote (CMPE 48A task Q1).
 *
 * Every core order edit and draft order workflow takes a lock whose key is
 * the order ID, with a 2 s wait and a 10 s lifetime. This includes the Admin
 * order edit routes that the quote manage page uses. The merchant preview and
 * the merchant send take the same key, so no edit of the draft runs while
 * they read its snapshot and commit the revision.
 */
export const QUOTE_DRAFT_LOCK = {
  /** How long a preview or a send waits for a running edit. */
  waitMs: 5_000,
  retryIntervalMs: 100,
  /** The lock ends by itself after this time if the process stops. */
  ttlSeconds: 30,
} as const;

export const QUOTE_DRAFT_BUSY_MESSAGE =
  "Another change to this quote is in progress. Review the quote again.";

export type QuoteDraftLock = { key: string; ownerId: string };

const isHeldLock = (error: unknown) =>
  (error as Error)?.message?.startsWith("Failed to acquire lock for key");

export const acquireQuoteDraftLockStep = createStep(
  "acquire-quote-draft-lock",
  async (input: { draft_order_id: string }, { container }) => {
    const locking = container.resolve<ILockingModule>(Modules.LOCKING);
    const lock: QuoteDraftLock = {
      key: input.draft_order_id,
      ownerId: `quote-draft:${randomUUID()}`,
    };
    const until = Date.now() + QUOTE_DRAFT_LOCK.waitMs;
    for (;;) {
      try {
        await locking.acquire(lock.key, {
          ownerId: lock.ownerId,
          expire: QUOTE_DRAFT_LOCK.ttlSeconds,
        });
        return new StepResponse(lock, lock);
      } catch (error) {
        if (!isHeldLock(error)) {
          throw error;
        }
        if (Date.now() >= until) {
          throw new MedusaError(
            MedusaError.Types.CONFLICT,
            QUOTE_DRAFT_BUSY_MESSAGE
          );
        }
        await sleep(QUOTE_DRAFT_LOCK.retryIntervalMs);
      }
    }
  },
  async (lock, { container }) => {
    if (!lock) {
      return;
    }
    const locking = container.resolve<ILockingModule>(Modules.LOCKING);
    await locking.release(lock.key, { ownerId: lock.ownerId });
  }
);

export const releaseQuoteDraftLockStep = createStep(
  "release-quote-draft-lock",
  async (lock: QuoteDraftLock, { container }) => {
    const locking = container.resolve<ILockingModule>(Modules.LOCKING);
    await locking.release(lock.key, { ownerId: lock.ownerId });
    return new StepResponse(void 0);
  }
);
