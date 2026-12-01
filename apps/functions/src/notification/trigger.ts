import { Topic } from "../shared/contract.ts";
import { everyDeliveryRuns } from "../shared/stores.ts";
import {
  createPubSubTrigger,
  type PubSubTriggerOptions,
} from "../shared/trigger.ts";
import type { NotificationStores } from "./capture.ts";
import { createNotificationHandler } from "./handler.ts";

/** The function name in logs and rejection records. */
export const NOTIFICATION_FUNCTION = "notification";

/**
 * The trigger of the notification function (CMPE 48A task N2).
 *
 * The delivery receipt of each send key is the duplicate guard (N3,
 * `delivery.ts`), so the trigger keeps no receipts of its own, as in Q2:
 * every delivery runs the handler. An `accepted` receipt sends nothing, a
 * `failed` receipt gives its terminal outcome again, and a `sending` receipt
 * is retried with the same key or reconciled with the transport's record,
 * the create-once message object. A duplicate therefore logs the outcome
 * `processed`, not `duplicate`. Each terminal outcome gets one rejection
 * object under the capture prefix.
 */
export type NotificationTriggerOptions = Pick<
  PubSubTriggerOptions<typeof Topic.NOTIFICATIONS>,
  "logger" | "maxEventAgeMs" | "now"
>;

export const createNotificationTrigger = (
  stores: NotificationStores,
  options: NotificationTriggerOptions = {}
) =>
  createPubSubTrigger({
    ...options,
    name: NOTIFICATION_FUNCTION,
    topic: Topic.NOTIFICATIONS,
    receipts: everyDeliveryRuns,
    rejections: stores.rejections,
    handle: createNotificationHandler(stores, { now: options.now }),
  });
