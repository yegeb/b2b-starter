import type {
  EventKind,
  NotificationRecipient,
  TemplateType,
} from "../shared/contract.ts";

/**
 * The e-mail adapter contract of the notification function (CMPE 48A task
 * N2).
 *
 * The handler renders one message for one recipient and gives it to an
 * `EmailAdapter`. The team selected a capture transport for every
 * environment on 30 November 2026, so `CaptureTransport` in `capture.ts` is
 * the only implementation: it stores the message in a private bucket and
 * sends nothing. Another transport implements the same interface.
 *
 * Rules of each adapter:
 *
 * - `deliveryKey` is the same on every attempt of one message. N2 uses the
 *   per-recipient event ID. An adapter must not deliver a second message for
 *   one key: a provider gets it as its idempotency key.
 * - A resolved `DeliveryResult` means that the transport accepted the
 *   message. A `PermanentEventError` means that no attempt can deliver it.
 *   Any other error asks the trigger for a redelivery.
 * - Error messages hold no address and no message text.
 */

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
  /** The same key on every attempt of this message. */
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
}
