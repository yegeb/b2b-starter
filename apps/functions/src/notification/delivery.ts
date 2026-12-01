import { PermanentEventError } from "../shared/trigger.ts";
import {
  contentDigest,
  MAX_TIMELINE_EVENTS,
  RECEIPT_VERSION,
  ReceiptState,
  type DeliveryReceipt,
  type DeliveryReceiptStore,
  type ReceiptEvent,
  type StoredReceipt,
} from "./capture.ts";
import {
  classifySendError,
  PermanentSendError,
  SAME_KEY_RETRY_MS,
  type DeliveryResult,
  type EmailAdapter,
  type OutgoingEmail,
} from "./email.ts";

/**
 * Idempotent send with a delivery receipt (CMPE 48A task N3).
 *
 * The receipt of a send key moves through these states. Each write has a
 * generation precondition, and a delivery that loses a race reads the
 * receipt again.
 *
 * | Receipt found                         | Action                                               |
 * | ------------------------------------- | ---------------------------------------------------- |
 * | None                                  | Create the `sending` intent, then send.              |
 * | `accepted`                            | Send nothing. The delivery is done.                  |
 * | `failed`                              | Send nothing. The same terminal outcome again.       |
 * | `sending`, window younger than 23 h   | The earlier attempt is ambiguous. Count the attempt  |
 * |                                       | and send again with the same key.                    |
 * | `sending`, window 23 h or older       | Reconcile first: ask the transport for its record of |
 * |                                       | the key. Accept the found send, or open a new window |
 * |                                       | and send when the transport accepted none.           |
 *
 * After a send:
 *
 * - The transport accepted the message: the receipt becomes `accepted`.
 * - The transport refused it (`PermanentSendError`): the receipt becomes
 *   `failed` with the code and the redacted detail, and the error goes to
 *   the trigger as a terminal outcome.
 * - Any other error, for example a timeout after the transport accepted the
 *   message: the receipt stays `sending`, and the trigger asks for a
 *   redelivery.
 *
 * The first terminal state wins: a receipt that is `accepted` or `failed`
 * never changes again.
 */

/** Receipt writes that one delivery tries before it asks for a retry. */
export const MAX_RECEIPT_WRITES = 8;

export type SendOutcome = StoredReceipt & {
  /** True when this delivery sent the message that the transport accepted. */
  sent: boolean;
};

export type SendWithReceiptOptions = {
  transport: EmailAdapter;
  receipts: DeliveryReceiptStore;
  now: () => number;
};

const retryable = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

const iso = (time: number) => new Date(time).toISOString();

/** The smallest part of a message that `withoutMessage` removes. */
const MIN_SCRUBBED_LENGTH = 4;

/**
 * `detail` without the addresses, the subject and the text lines of
 * `email`. A transport must keep them out of its errors, and this keeps a
 * transport that echoes the message from storing it in a receipt.
 */
export const withoutMessage = (detail: string, email: OutgoingEmail): string => {
  const parts = [
    email.to,
    email.intendedRecipient.email,
    email.subject,
    ...email.text.split("\n"),
  ]
    .map((part) => part.trim())
    .filter((part) => part.length >= MIN_SCRUBBED_LENGTH)
    .sort((a, b) => b.length - a.length);
  let scrubbed = detail;
  for (const part of parts) {
    scrubbed = scrubbed.split(part).join("<message>");
  }
  return scrubbed;
};

/** `receipt` with `event` added. The timeline keeps its first event. */
const withEvent = (receipt: DeliveryReceipt, event: ReceiptEvent): DeliveryReceipt => {
  const timeline = [...receipt.timeline, event];
  return {
    ...receipt,
    timeline:
      timeline.length > MAX_TIMELINE_EVENTS
        ? [timeline[0]!, ...timeline.slice(timeline.length - MAX_TIMELINE_EVENTS + 1)]
        : timeline,
  };
};

const nextAttempt = (receipt: DeliveryReceipt, time: number): DeliveryReceipt =>
  withEvent(
    { ...receipt, attempts: receipt.attempts + 1 },
    { at: iso(time), event: "attempt", attempt: receipt.attempts + 1 }
  );

/** The intent of the first attempt of `email`. */
export const intentReceipt = (
  email: OutgoingEmail,
  transport: string,
  time: number
): DeliveryReceipt => ({
  version: RECEIPT_VERSION,
  state: ReceiptState.SENDING,
  delivery_key: email.deliveryKey,
  event_id: email.references.event_id,
  business_event_id: email.references.business_event_id,
  kind: email.references.kind,
  template: email.references.template,
  recipient: { id: email.intendedRecipient.id, role: email.intendedRecipient.role },
  destination_mode: email.destinationMode,
  transport,
  content_sha256: contentDigest(email),
  window_started_at: iso(time),
  attempts: 1,
  timeline: [{ at: iso(time), event: "attempt", attempt: 1 }],
});

const accepted = (
  receipt: DeliveryReceipt,
  result: DeliveryResult,
  time: number
): DeliveryReceipt =>
  withEvent(
    {
      ...receipt,
      state: ReceiptState.ACCEPTED,
      transport: result.transport,
      transport_message_id: result.transportMessageId,
      accepted_at: iso(time),
    },
    { at: iso(time), event: "accepted" }
  );

export const sendWithReceipt = async (
  email: OutgoingEmail,
  options: SendWithReceiptOptions
): Promise<SendOutcome> => {
  const { transport, receipts, now } = options;
  const contentSha256 = contentDigest(email);

  /** The receipt of the key, checked against this message. */
  const read = async (): Promise<StoredReceipt | undefined> => {
    const stored = await receipts.read(email.deliveryKey);
    if (
      stored &&
      (stored.receipt.event_id !== email.references.event_id ||
        stored.receipt.content_sha256 !== contentSha256)
    ) {
      throw new PermanentEventError(
        "RECEIPT_CONFLICT",
        "a receipt with another event or content exists for the send key"
      );
    }
    return stored;
  };

  /**
   * Moves a `sending` receipt to the state that `update` gives. A receipt
   * that is already terminal stays as it is.
   */
  const settle = async (
    from: StoredReceipt,
    update: (receipt: DeliveryReceipt) => DeliveryReceipt
  ): Promise<StoredReceipt> => {
    let current: StoredReceipt | undefined = from;
    for (let write = 0; write < MAX_RECEIPT_WRITES; write += 1) {
      if (current.receipt.state !== ReceiptState.SENDING) return current;
      const replaced = await receipts.replace(update(current.receipt), current.generation);
      if (replaced) return replaced;
      current = await read();
      if (!current) {
        throw retryable("RECEIPT_REMOVED", "the receipt was removed during the delivery");
      }
    }
    throw retryable("RECEIPT_CONTENDED", "the receipt changed on each write of this delivery");
  };

  /** Sends with the intent `intent` stored and records the outcome. */
  const send = async (intent: StoredReceipt): Promise<SendOutcome> => {
    let result: DeliveryResult;
    try {
      result = await transport.send(email);
    } catch (error) {
      const failure = classifySendError(error);
      if (failure.outcome !== "refused") {
        // A terminal error of the function, or an ambiguous send: the
        // receipt stays `sending`.
        throw error;
      }
      const detail = withoutMessage(failure.detail, email);
      const time = now();
      const settled = await settle(intent, (receipt) =>
        withEvent(
          {
            ...receipt,
            state: ReceiptState.FAILED,
            failure: { code: failure.code, detail },
            failed_at: iso(time),
          },
          { at: iso(time), event: "failed", code: failure.code }
        )
      );
      if (settled.receipt.state === ReceiptState.ACCEPTED) {
        return { ...settled, sent: false };
      }
      throw new PermanentSendError(failure.code, detail);
    }
    const settled = await settle(intent, (receipt) => accepted(receipt, result, now()));
    return { ...settled, sent: true };
  };

  for (let write = 0; write < MAX_RECEIPT_WRITES; write += 1) {
    const current = await read();
    if (!current) {
      const created = await receipts.create(intentReceipt(email, transport.transport, now()));
      if (created) return send(created);
      continue;
    }

    const { receipt } = current;
    if (receipt.state === ReceiptState.ACCEPTED) {
      return { ...current, sent: false };
    }
    if (receipt.state === ReceiptState.FAILED) {
      throw new PermanentSendError(
        receipt.failure?.code ?? "SEND_REFUSED",
        receipt.failure?.detail ?? "the transport refused the message"
      );
    }

    // An earlier attempt sent or was about to send, and recorded no outcome.
    const time = now();
    const windowStart = Date.parse(receipt.window_started_at);
    if (Number.isFinite(windowStart) && time - windowStart < SAME_KEY_RETRY_MS) {
      const retried = await receipts.replace(nextAttempt(receipt, time), current.generation);
      if (retried) return send(retried);
      continue;
    }

    // The key window may have ended, so a send could deliver a second
    // message. Reconcile with the transport's record before any retry.
    const found = await transport.lookup(email);
    if (found) {
      const settled = await settle(current, (latest) =>
        accepted(
          withEvent(latest, { at: iso(time), event: "reconciled", result: "accepted" }),
          found,
          time
        )
      );
      return { ...settled, sent: false };
    }
    const reopened = await receipts.replace(
      nextAttempt(
        withEvent(
          { ...receipt, window_started_at: iso(time) },
          { at: iso(time), event: "reconciled", result: "not_found" }
        ),
        time
      ),
      current.generation
    );
    if (reopened) return send(reopened);
  }
  throw retryable("RECEIPT_CONTENDED", "the receipt changed on each write of this delivery");
};
