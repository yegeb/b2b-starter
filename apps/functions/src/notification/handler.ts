import type {
  ApprovalRequestedEnvelope,
  OrderPlacedEnvelope,
} from "../shared/contract.ts";
import { PermanentEventError, type EventHandler } from "../shared/trigger.ts";
import {
  contentDigest,
  RECEIPT_VERSION,
  type NotificationStores,
} from "./capture.ts";
import { checkContent } from "./content.ts";
import { destinationOf, type OutgoingEmail } from "./email.ts";
import { renderTemplate } from "./render.ts";
import { findTemplate } from "./templates.ts";

/**
 * The notification handler (CMPE 48A task N2). The trigger has checked the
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
 * 5. Give the message to the e-mail adapter with the event ID as its
 *    delivery key.
 * 6. Store the redacted receipt.
 *
 * A storage error is not terminal: the trigger answers with a retry, and the
 * create-once objects make the next attempt write nothing twice.
 */

export type NotificationEnvelope = ApprovalRequestedEnvelope | OrderPlacedEnvelope;

export type NotificationHandlerOptions = {
  now?: () => number;
};

export const createNotificationHandler = (
  stores: NotificationStores,
  options: NotificationHandlerOptions = {}
): EventHandler<NotificationEnvelope> => {
  const now = options.now ?? Date.now;
  return async (envelope) => {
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

    const email: OutgoingEmail = {
      deliveryKey: envelope.event_id,
      to: destinationOf(stores.destination, envelope.recipient),
      destinationMode: stores.destination.mode,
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
    const delivery = await stores.transport.send(email);
    const stored = await stores.receipts.record({
      version: RECEIPT_VERSION,
      state: "accepted",
      delivery_key: email.deliveryKey,
      event_id: envelope.event_id,
      business_event_id: envelope.business_event_id,
      kind: envelope.kind,
      template: email.references.template,
      recipient: { id: envelope.recipient.id, role: envelope.recipient.role },
      destination_mode: email.destinationMode,
      transport: delivery.transport,
      transport_message_id: delivery.transportMessageId,
      content_sha256: contentDigest(email),
      accepted_at: new Date(now()).toISOString(),
    });
    return {
      transport: delivery.transport,
      transport_message_id: delivery.transportMessageId,
      receipt: stored.key,
    };
  };
};
