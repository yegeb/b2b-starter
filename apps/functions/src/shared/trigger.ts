import { randomUUID } from "node:crypto";
import { decodePubSubCloudEvent, type PubSubDelivery } from "./cloud-event.ts";
import {
  parseEnvelope,
  RejectionCode,
  safeEventId,
  type EnvelopeOf,
  type Rejection,
  type Topic,
} from "./contract.ts";
import { reasonOf, safeCode } from "./redact.ts";
import type {
  ClaimResult,
  ProcessedEventStore,
  RejectionRecord,
  RejectionStore,
} from "./stores.ts";

/**
 * Shared entry of the Pub/Sub-triggered functions (CMPE 48A task E4). The
 * notification function (N2) and the quote document function (Q2) wrap their
 * handlers with `createPubSubTrigger`.
 *
 * Outcomes of one delivery:
 *
 * | Outcome     | When                                                     | Response           |
 * | ----------- | -------------------------------------------------------- | ------------------ |
 * | `processed` | The handler returned and the receipt is stored.          | 204, acknowledged  |
 * | `duplicate` | A receipt exists for the business event ID.              | 204, acknowledged  |
 * | `rejected`  | The message breaks the contract, is older than the age   | 204, acknowledged  |
 * |             | bound, or the handler throws `PermanentEventError`.      |                    |
 * | retry       | The handler throws any other error, another delivery     | 500, redelivered   |
 * |             | holds the claim, or a store call fails.                  |                    |
 *
 * A rejection is terminal: it is logged with severity ERROR and recorded in
 * the rejection store with the event ID and a redacted reason. A retry is
 * logged with severity WARNING. No log line holds the message data, and the
 * error that reaches the Functions Framework holds only the redacted reason.
 *
 * The age bound ends the retries of one publish. Eventarc documents a
 * 24-hour retention for its trigger subscription, so the default bound of
 * 23 hours records a terminal outcome before the platform can drop the
 * message. A republish from the worker gets a new publish time.
 */

/** Below the 24-hour Eventarc retention, so the terminal record comes first. */
export const DEFAULT_MAX_EVENT_AGE_MS = 23 * 60 * 60 * 1000;
/** Longer than the 540 s maximum timeout of an event-driven function. */
export const DEFAULT_CLAIM_LEASE_MS = 10 * 60 * 1000;

export type LogSeverity = "INFO" | "WARNING" | "ERROR";

/** One structured log line. Cloud Logging reads `severity` and `message`. */
export type TriggerLogEntry = {
  severity: LogSeverity;
  message: string;
  function: string;
  outcome: "processed" | "duplicate" | "rejected" | "retry";
  event_id?: string;
  message_id?: string;
  kind?: string;
  code?: string;
  reason?: string;
  terminal?: boolean;
  bytes?: number;
  age_ms?: number;
  delivery_attempt?: number;
};

export type TriggerLogger = (entry: TriggerLogEntry) => void;

/** Writes one JSON line per entry to stdout. */
export const jsonLineLogger: TriggerLogger = (entry) => {
  process.stdout.write(`${JSON.stringify(entry)}\n`);
};

/**
 * An error that a retry cannot clear, for example a provider that rejects a
 * recipient. The trigger records it and acknowledges the delivery. The code
 * must be an upper-case identifier, and the message must hold no customer
 * details. The trigger redacts it again.
 */
export class PermanentEventError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "PermanentEventError";
    this.code = code;
  }
}

/** The error that the trigger throws to get a redelivery. */
export class RetryableDeliveryError extends Error {
  readonly reason: string;

  constructor(reason: string) {
    super(reason);
    this.name = "RetryableDeliveryError";
    this.reason = reason;
  }
}

export type HandlerContext = {
  eventId: string;
  messageId?: string;
  publishTime?: Date;
  deliveryAttempt?: number;
};

export type EventHandler<E> = (
  envelope: E,
  context: HandlerContext
) => Promise<Record<string, string> | void>;

export type PubSubTriggerOptions<T extends Topic> = {
  /** The function name in logs and records. */
  name: string;
  /** The topic of the trigger. Kinds of the other topic are rejected. */
  topic: T;
  handle: EventHandler<EnvelopeOf<T>>;
  receipts: ProcessedEventStore;
  rejections?: RejectionStore;
  logger?: TriggerLogger;
  maxEventAgeMs?: number;
  claimLeaseMs?: number;
  now?: () => number;
};

export type TriggerOutcome =
  | { outcome: "processed"; eventId: string; messageId?: string }
  | { outcome: "duplicate"; eventId: string; messageId?: string }
  | {
      outcome: "rejected";
      code: string;
      reason: string;
      eventId?: string;
      messageId?: string;
    };

export type PubSubTrigger = {
  /** Handle one delivery. A throw asks for a redelivery. */
  handle(cloudEvent: unknown): Promise<TriggerOutcome>;
  /** The function to register with `functions.cloudEvent`. */
  cloudEventFunction(cloudEvent: unknown): Promise<void>;
};

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const createPubSubTrigger = <T extends Topic>(
  options: PubSubTriggerOptions<T>
): PubSubTrigger => {
  const log = options.logger ?? jsonLineLogger;
  const now = options.now ?? Date.now;
  const maxEventAgeMs = options.maxEventAgeMs ?? DEFAULT_MAX_EVENT_AGE_MS;
  const leaseMs = options.claimLeaseMs ?? DEFAULT_CLAIM_LEASE_MS;
  for (const [name, value] of [
    ["maxEventAgeMs", maxEventAgeMs],
    ["claimLeaseMs", leaseMs],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new RangeError(`${name} must be a positive integer`);
    }
  }

  const retry = (
    fields: Omit<TriggerLogEntry, "severity" | "message" | "function" | "outcome">,
    reason: string
  ): never => {
    log({
      severity: "WARNING",
      message: "Event delivery failed and will be retried",
      function: options.name,
      outcome: "retry",
      terminal: false,
      ...fields,
      reason,
    });
    throw new RetryableDeliveryError(reason);
  };

  const reject = async (
    rejection: Rejection | { code: string; detail: string },
    fields: Omit<TriggerLogEntry, "severity" | "message" | "function" | "outcome">
  ): Promise<TriggerOutcome> => {
    const reason = reasonOf(rejection.code, rejection.detail);
    const record: RejectionRecord = {
      function: options.name,
      ...(fields.event_id ? { event_id: fields.event_id } : {}),
      ...(fields.message_id ? { message_id: fields.message_id } : {}),
      code: rejection.code,
      reason,
      rejected_at: new Date(now()).toISOString(),
    };
    try {
      await options.rejections?.record(record);
    } catch (error) {
      // Without the record a reviewer could not see the outcome, so retry.
      retry(fields, reasonOf("REJECTION_NOT_RECORDED", errorText(error)));
    }
    log({
      severity: "ERROR",
      message: "Event rejected without effect",
      function: options.name,
      outcome: "rejected",
      terminal: true,
      ...fields,
      code: rejection.code,
      reason,
    });
    return {
      outcome: "rejected",
      code: rejection.code,
      reason,
      eventId: fields.event_id,
      messageId: fields.message_id,
    };
  };

  const handle = async (cloudEvent: unknown): Promise<TriggerOutcome> => {
    const decoded = decodePubSubCloudEvent(cloudEvent);
    if (!decoded.ok) {
      return reject(decoded.rejection, {
        event_id: safeEventId(decoded.attributes.event_id),
        message_id: decoded.messageId,
      });
    }
    const delivery: PubSubDelivery = decoded.delivery;
    const ageMs = delivery.publishTime
      ? Math.max(0, now() - delivery.publishTime.getTime())
      : undefined;
    const fields = {
      event_id: safeEventId(delivery.attributes.event_id),
      message_id: delivery.messageId,
      bytes: delivery.data.length,
      ...(ageMs === undefined ? {} : { age_ms: ageMs }),
      ...(delivery.deliveryAttempt
        ? { delivery_attempt: delivery.deliveryAttempt }
        : {}),
    };

    const parsed = parseEnvelope(options.topic, delivery.data, delivery.attributes);
    if (!parsed.ok) {
      return reject(parsed.rejection, fields);
    }
    const envelope = parsed.envelope;
    const eventId = envelope.event_id;
    const known = { ...fields, event_id: eventId, kind: envelope.kind };

    const token = `${delivery.messageId ?? "message"}:${randomUUID()}`;
    let claim: ClaimResult;
    try {
      claim = await options.receipts.claim(eventId, {
        token,
        now: now(),
        leaseMs,
      });
    } catch (error) {
      return retry(known, reasonOf("RECEIPT_STORE_ERROR", errorText(error)));
    }
    if (claim.state === "processed") {
      log({
        severity: "INFO",
        message: "Duplicate event acknowledged without effect",
        function: options.name,
        outcome: "duplicate",
        ...known,
      });
      return { outcome: "duplicate", eventId, messageId: delivery.messageId };
    }
    if (claim.state === "busy") {
      return retry(
        known,
        reasonOf("IN_PROGRESS", "another delivery holds the claim of this event")
      );
    }

    if (ageMs !== undefined && ageMs > maxEventAgeMs) {
      await options.receipts.release(eventId, token).catch(() => undefined);
      return reject(
        {
          code: RejectionCode.EXPIRED,
          detail: `the message is ${ageMs} ms old. The bound is ${maxEventAgeMs} ms.`,
        },
        known
      );
    }

    let result: Record<string, string> | void;
    try {
      result = await options.handle(envelope, {
        eventId,
        messageId: delivery.messageId,
        publishTime: delivery.publishTime,
        deliveryAttempt: delivery.deliveryAttempt,
      });
    } catch (error) {
      await options.receipts.release(eventId, token).catch(() => undefined);
      if (error instanceof PermanentEventError) {
        return reject(
          {
            code: safeCode(error.code, RejectionCode.PERMANENT_HANDLER_ERROR),
            detail: error.message,
          },
          known
        );
      }
      return retry(
        known,
        reasonOf(
          safeCode((error as { code?: unknown } | null)?.code, "HANDLER_ERROR"),
          errorText(error)
        )
      );
    }

    try {
      await options.receipts.complete(eventId, {
        event_id: eventId,
        ...(delivery.messageId ? { message_id: delivery.messageId } : {}),
        processed_at: new Date(now()).toISOString(),
        ...(result ? { result } : {}),
      });
    } catch (error) {
      // The effect happened without a receipt. The redelivery runs the
      // handler again, so the effect itself must be idempotent by event ID.
      return retry(known, reasonOf("RECEIPT_STORE_ERROR", errorText(error)));
    }
    log({
      severity: "INFO",
      message: "Event processed",
      function: options.name,
      outcome: "processed",
      ...known,
    });
    return { outcome: "processed", eventId, messageId: delivery.messageId };
  };

  return {
    handle,
    async cloudEventFunction(cloudEvent: unknown) {
      await handle(cloudEvent);
    },
  };
};
