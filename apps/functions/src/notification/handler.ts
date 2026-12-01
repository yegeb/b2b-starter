import type {
  ApprovalRequestedEnvelope,
  OrderPlacedEnvelope,
} from "../shared/contract.ts";
import { PermanentEventError, type EventHandler } from "../shared/trigger.ts";
import type { NotificationStores } from "./capture.ts";
import { checkContent } from "./content.ts";
import { sendWithReceipt } from "./delivery.ts";
import { destinationOf, type DestinationPolicy, type OutgoingEmail } from "./email.ts";
import { renderTemplate } from "./render.ts";
import { deriveSendKey } from "./send-key.ts";
import { findTemplate } from "./templates.ts";

/**
 * The notification handler (CMPE 48A tasks N2 and N3). The trigger has checked the
 * envelope with the version 1 contract: the business IDs, the derived event
 * ID, the recipient and its role, and the template reference of the kind.
 *
 * The worker resolved the recipient with the N1 rules before it published,
 * so the envelope names one recipient and the handler reads no database.
 *
 * 1. Find the template of the envelope in the catalog.
 * 2. Check the content fields against the schema of the template. Invalid
 *    content is a terminal `INVALID_CONTENT` failure.
 * 3. Render the subject and the text.
 * 4. Address the message: the test destination in test mode, otherwise the
 *    resolved address. The message keeps the logical recipient.
 * 5. Derive the send key from the business event ID and the recipient ID.
 * 6. Send the message with the send key as its idempotency key, with the
 *    receipt protocol of `delivery.ts`: an intent before the send, then the
 *    accepted or failed state. A delivery that finds an accepted receipt
 *    sends nothing.
 *
 * A storage error or a send without an answer is not terminal: the trigger
 * answers with a retry, and the next attempt sends with the same key.
 */

export type NotificationEnvelope = ApprovalRequestedEnvelope | OrderPlacedEnvelope;

export type NotificationHandlerOptions = {
  now?: () => number;
};

/**
 * The rendered message of `envelope` with its send key, addressed with
 * `destination`. Throws `PermanentEventError` for an unknown template or
 * invalid content.
 */
export const notificationEmail = (
  envelope: NotificationEnvelope,
  destination: DestinationPolicy
): OutgoingEmail => {
  const template = findTemplate(envelope.template.type, envelope.template.version);
  if (!template || template.kind !== envelope.kind) {
    // The contract accepts only the template of the kind, so this is a
    // catalog that differs from the contract.
    throw new PermanentEventError(
      "UNKNOWN_TEMPLATE",
      `no template ${envelope.template.type} version ${envelope.template.version} for ${envelope.kind}`
    );
  }
  const content = checkContent(
    template.type,
    envelope.content as unknown as Record<string, unknown>
  );
  if (!content.ok) {
    throw new PermanentEventError(
      "INVALID_CONTENT",
      `missing or invalid content fields: ${content.invalid.join(", ")}`
    );
  }
  const rendered = renderTemplate(template, content.fields);
  return {
    deliveryKey: deriveSendKey(envelope.business_event_id, envelope.recipient.id),
    to: destinationOf(destination, envelope.recipient),
    destinationMode: destination.mode,
    subject: rendered.subject,
    text: rendered.text,
    intendedRecipient: envelope.recipient,
    references: {
      event_id: envelope.event_id,
      business_event_id: envelope.business_event_id,
      kind: envelope.kind,
      template: { type: template.type, version: template.version },
    },
  };
};

export const createNotificationHandler = (
  stores: NotificationStores,
  options: NotificationHandlerOptions = {}
): EventHandler<NotificationEnvelope> => {
  const now = options.now ?? Date.now;
  return async (envelope) => {
    const email = notificationEmail(envelope, stores.destination);
    const outcome = await sendWithReceipt(email, {
      transport: stores.transport,
      receipts: stores.receipts,
      now,
    });
    return {
      send_key: email.deliveryKey,
      receipt: outcome.key,
      receipt_state: outcome.receipt.state,
      sent: String(outcome.sent),
      transport: outcome.receipt.transport,
      transport_message_id: outcome.receipt.transport_message_id ?? "",
    };
  };
};
