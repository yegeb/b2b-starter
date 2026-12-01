import type {
  EventKind,
  NotificationRecipient,
  TemplateType,
} from "../shared/contract.ts";
import { redactText, safeCode } from "../shared/redact.ts";
import { PermanentEventError } from "../shared/trigger.ts";

/**
 * The e-mail adapter contract of the notification function (CMPE 48A tasks
 * N2 and N3).
 *
 * The handler renders one message for one recipient and gives it to an
 * `EmailAdapter`. The team selected a capture transport for every
 * environment on 30 November 2026, so `CaptureTransport` in `capture.ts` is
 * the only implementation: it stores the message in a private bucket and
 * sends nothing. Another transport implements the same interface.
 *
 * Rules of each adapter:
 *
 * - `deliveryKey` is the send key of the message (`send-key.ts`). It is the
 *   same on every attempt, and a provider gets it as its idempotency key.
 * - `send` accepts one message for one key at most once while the key is
 *   less than `SEND_KEY_WINDOW_MS` old. A second `send` with the same key
 *   and the same message in that window resolves with the result of the
 *   first one and delivers nothing. After the window a provider can deliver
 *   the message again, so the handler reconciles before it sends with an
 *   older key.
 * - `lookup` returns the transport's record of the message that it
 *   accepted for the key, or undefined when it accepted none. The answer
 *   must be authoritative: the handler sends again after an undefined
 *   answer. It throws `PermanentEventError` when the record is of another
 *   message.
 * - A resolved `DeliveryResult` means that the transport accepted the
 *   message. A `PermanentSendError` means that the transport refused the
 *   message and no attempt can deliver it. Any other error, for example a
 *   timeout, leaves the send ambiguous: the transport may have accepted it.
 * - Error messages hold no address and no message text.
 */

/** A provider keeps an idempotency key for 24 hours after its first use. */
export const SEND_KEY_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * The handler sends again with the same key only while the current key
 * window is younger than this. The hour of margin covers clock skew between
 * instances and the 540 s maximum run of an attempt, so no attempt of the
 * window is in flight after it.
 */
export const SAME_KEY_RETRY_MS = SEND_KEY_WINDOW_MS - 60 * 60 * 1000;

/**
 * The transport refused the message, for example a bounced recipient. No
 * attempt can deliver it, so the handler records a `failed` receipt and the
 * trigger records a terminal outcome.
 */
export class PermanentSendError extends PermanentEventError {
  constructor(code: string, message: string) {
    super(code, message);
    this.name = "PermanentSendError";
  }
}

/** How the handler treats an error of `send`. */
export type SendErrorClass =
  /** The transport refused the message: a terminal `failed` receipt. */
  | { outcome: "refused"; code: string; detail: string }
  /** A terminal error of the function, for example a conflict. */
  | { outcome: "terminal"; code: string }
  /** The transport may have accepted the message: retry with the same key. */
  | { outcome: "ambiguous"; code: string };

/** The class of an error of `send`, with a code and a redacted detail. */
export const classifySendError = (error: unknown): SendErrorClass => {
  if (error instanceof PermanentSendError) {
    const code = safeCode(error.code, "SEND_REFUSED");
    return { outcome: "refused", code, detail: redactText(error.message) };
  }
  if (error instanceof PermanentEventError) {
    return { outcome: "terminal", code: safeCode(error.code, "PERMANENT_HANDLER_ERROR") };
  }
  return {
    outcome: "ambiguous",
    code: safeCode((error as { code?: unknown } | null)?.code, "SEND_FAILED"),
  };
};

/** Where the function addresses each message. */
export const DestinationMode = {
  /**
   * Provider-test mode: every message goes to the test destination, and the
   * message keeps the logical recipient for assertions.
   */
  TEST: "test",
  /** Every message goes to the resolved address of its recipient. */
  RECIPIENT: "recipient",
} as const;

export type DestinationMode = (typeof DestinationMode)[keyof typeof DestinationMode];

export type DestinationPolicy =
  | { mode: typeof DestinationMode.TEST; testDestination: string }
  | { mode: typeof DestinationMode.RECIPIENT };

/** The address that receives the message of `recipient`. */
export const destinationOf = (
  policy: DestinationPolicy,
  recipient: NotificationRecipient
): string =>
  policy.mode === DestinationMode.TEST ? policy.testDestination : recipient.email;

export type OutgoingEmail = {
  /** The send key: the same key on every attempt of this message. */
  deliveryKey: string;
  /** The address that receives the message. */
  to: string;
  destinationMode: DestinationMode;
  subject: string;
  /** Plain text with `\n` line breaks. */
  text: string;
  /**
   * The recipient that the worker resolved. In test mode `to` is the test
   * destination, and this field keeps the logical recipient.
   */
  intendedRecipient: NotificationRecipient;
  /** Business references. They hold no customer details. */
  references: {
    event_id: string;
    business_event_id: string;
    kind: typeof EventKind.APPROVAL_REQUESTED | typeof EventKind.ORDER_PLACED;
    template: { type: TemplateType; version: number };
  };
};

export type DeliveryResult = {
  /** The transport name, for example `capture`. */
  transport: string;
  /** The ID of the accepted message at the transport. */
  transportMessageId: string;
};

export interface EmailAdapter {
  readonly transport: string;
  send(email: OutgoingEmail): Promise<DeliveryResult>;
  lookup(email: OutgoingEmail): Promise<DeliveryResult | undefined>;
}
