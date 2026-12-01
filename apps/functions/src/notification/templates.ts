import {
  EventKind,
  RecipientRole,
  TEMPLATE_VERSION,
  TemplateType,
} from "../shared/contract.ts";

/**
 * The notification template catalog (CMPE 48A tasks N1 and N2).
 *
 * N1 froze the catalog in `fixtures/v1/notification-templates.json`, and
 * the worker stages each envelope with the template of its kind. The
 * function is deployed without the fixtures, so it keeps this copy, as the
 * backend does. A unit test keeps the copy equal to the fixture.
 *
 * A `{{field}}` placeholder names one content field of the envelope. The
 * subject is one line, and the text is plain text.
 */

export type NotificationTemplate = {
  type: TemplateType;
  version: number;
  kind: typeof EventKind.APPROVAL_REQUESTED | typeof EventKind.ORDER_PLACED;
  recipient_rule: "company_admins" | "order_buyer";
  recipient_role: RecipientRole;
  subject: string;
  text: string;
  content_fields: readonly string[];
};

export const NOTIFICATION_TEMPLATES: readonly NotificationTemplate[] = [
  {
    type: TemplateType.APPROVAL_REQUEST,
    version: TEMPLATE_VERSION,
    kind: EventKind.APPROVAL_REQUESTED,
    recipient_rule: "company_admins",
    recipient_role: RecipientRole.COMPANY_ADMIN,
    subject: "Approval requested for a {{company_name}} cart",
    text:
      "A cart of {{company_name}} waits for your approval.\n" +
      "Items: {{item_count}}\n" +
      "Total: {{total}} {{currency_code}}\n" +
      "Review the request in the approvals page of your account.",
    content_fields: ["company_name", "item_count", "total", "currency_code"],
  },
  {
    type: TemplateType.ORDER_CONFIRMATION,
    version: TEMPLATE_VERSION,
    kind: EventKind.ORDER_PLACED,
    recipient_rule: "order_buyer",
    recipient_role: RecipientRole.BUYER,
    subject: "Order #{{order_display_id}} confirmed",
    text:
      "We received your order #{{order_display_id}}.\n" +
      "Items: {{item_count}}\n" +
      "Total: {{total}} {{currency_code}}\n" +
      "You can follow the order in the orders page of your account.",
    content_fields: [
      "order_display_id",
      "item_count",
      "total",
      "currency_code",
    ],
  },
];

/** The template of `type` and `version`, or undefined. */
export const findTemplate = (
  type: string,
  version: number
): NotificationTemplate | undefined =>
  NOTIFICATION_TEMPLATES.find(
    (template) => template.type === type && template.version === version
  );
