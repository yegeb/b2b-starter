import { createHash } from "node:crypto";

/**
 * The send key of a notification (CMPE 48A task N3).
 *
 * The worker stages one envelope for each recipient of a business event,
 * and its event ID is `<business_event_id>-to-<recipient.id>`. The function
 * derives one send key from the business event ID and the recipient ID:
 *
 *   `ntf1-` + SHA-256 of `["notification-send", 1, business_event_id, recipient_id]`
 *
 * - The key is the same for each delivery, redelivery and replay of one
 *   envelope, because it reads only the two IDs.
 * - Two recipients of one business event, and one recipient of two
 *   business events, get different keys.
 * - The key has a fixed length of 69 characters from `[a-z0-9-]`. Both IDs
 *   can be 200 characters long, so the event ID itself can be longer than
 *   the 256 characters that a provider accepts as its idempotency key.
 * - The digest reads a JSON array, so no two pairs of IDs give one input.
 * - `ntf1` names version 1 of this rule. A new rule needs a new prefix,
 *   because a new key for an old event would send its message again.
 *
 * The key names no customer detail, so logs, object names and receipts can
 * hold it.
 */

export const SEND_KEY_PREFIX = "ntf1-";
const SEND_KEY_RULE = "notification-send";
const SEND_KEY_RULE_VERSION = 1;

export const SEND_KEY = /^ntf1-[0-9a-f]{64}$/;

export const deriveSendKey = (businessEventId: string, recipientId: string): string =>
  SEND_KEY_PREFIX +
  createHash("sha256")
    .update(JSON.stringify([SEND_KEY_RULE, SEND_KEY_RULE_VERSION, businessEventId, recipientId]))
    .digest("hex");
