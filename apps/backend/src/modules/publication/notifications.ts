/**
 * Notification recipients and templates, version 1 (CMPE 48A task N1).
 *
 * The worker resolves the recipients of each committed notification effect
 * from authoritative records and stages one envelope per recipient. The
 * notification function (N2) renders the template that the envelope names
 * from the content that the envelope carries, so it needs no database.
 *
 * | Kind                 | Recipient rule  | Role            | Template type        |
 * | -------------------- | --------------- | --------------- | -------------------- |
 * | `approval.requested` | `company_admins` | `company_admin` | `approval_request`   |
 * | `order.placed`       | `order_buyer`    | `buyer`         | `order_confirmation` |
 *
 * `company_admins`: the pending Admin-type approval's cart, its linked
 * company, and every employee of that company with `is_admin` whose linked
 * customer has an e-mail address. Each customer, and each address, gets one
 * envelope.
 *
 * `order_buyer`: the customer of the placed order, at the e-mail address
 * that the order committed.
 *
 * A rule that selects no recipient stages one `unrouted` record with the
 * `NO_RECIPIENT` reason instead of an envelope.
 *
 * The recipient ID is the customer ID. It names no customer detail, so the
 * per-recipient event ID can appear in logs and Pub/Sub attributes. The
 * e-mail address appears only in the envelope, which no log line holds.
 *
 * `apps/functions/fixtures/v1/notification-templates.json` holds the same
 * catalog for the function, and a unit test keeps both equal. The recipient
 * role and the template type of a kind never change, because the function
 * checks them in each envelope.
 */

export const NotificationRecipientRule = {
  COMPANY_ADMINS: "company_admins",
  ORDER_BUYER: "order_buyer",
} as const;

export type NotificationRecipientRule =
  (typeof NotificationRecipientRule)[keyof typeof NotificationRecipientRule];

export const NotificationRecipientRole = {
  COMPANY_ADMIN: "company_admin",
  BUYER: "buyer",
} as const;

export type NotificationRecipientRole =
  (typeof NotificationRecipientRole)[keyof typeof NotificationRecipientRole];

export const NotificationTemplateType = {
  APPROVAL_REQUEST: "approval_request",
  ORDER_CONFIRMATION: "order_confirmation",
} as const;

export type NotificationTemplateType =
  (typeof NotificationTemplateType)[keyof typeof NotificationTemplateType];

/** The resolved recipient of one envelope. */
export type NotificationRecipient = {
  /** The opaque recipient ID: the customer ID. */
  id: string;
  /** The logical recipient: the role that the rule selected. */
  role: NotificationRecipientRole;
  /** The resolved delivery address. Never log it. */
  email: string;
};

/** The template that the function renders, frozen when the worker stages. */
export type NotificationTemplateRef = {
  type: NotificationTemplateType;
  version: number;
};

/** Content of the approval request to a company admin. */
export type ApprovalRequestContent = {
  company_name: string;
  /** The sum of the cart's line item quantities. */
  item_count: number;
  /** The cart total in major units, as a decimal string. */
  total: string;
  currency_code: string;
};

/** Content of the order confirmation to the buyer. */
export type OrderConfirmationContent = {
  order_display_id: number;
  /** The sum of the order's line item quantities. */
  item_count: number;
  /** The order total in major units, as a decimal string. */
  total: string;
  currency_code: string;
};

export type NotificationTemplate = {
  type: NotificationTemplateType;
  version: number;
  /** The publication kind whose envelopes use the template. */
  kind: "approval.requested" | "order.placed";
  recipient_rule: NotificationRecipientRule;
  recipient_role: NotificationRecipientRole;
  /** `{{field}}` placeholders name content fields. */
  subject: string;
  /** Plain text. `{{field}}` placeholders name content fields. */
  text: string;
  /** The content fields that each envelope of the kind carries. */
  content_fields: readonly string[];
};

/**
 * The template catalog. Each entry is one frozen template version. A change
 * to a subject, a text or the content fields adds an entry with a new
 * version and keeps the earlier one, so a staged envelope always renders
 * with the template that it names. New envelopes use the latest version of
 * their kind.
 */
export const NOTIFICATION_TEMPLATE_CATALOG = [
  {
    type: NotificationTemplateType.APPROVAL_REQUEST,
    version: 1,
    kind: "approval.requested",
    recipient_rule: NotificationRecipientRule.COMPANY_ADMINS,
    recipient_role: NotificationRecipientRole.COMPANY_ADMIN,
    subject: "Approval requested for a {{company_name}} cart",
    text:
      "A cart of {{company_name}} waits for your approval.\n" +
      "Items: {{item_count}}\n" +
      "Total: {{total}} {{currency_code}}\n" +
      "Review the request in the approvals page of your account.",
    content_fields: ["company_name", "item_count", "total", "currency_code"],
  },
  {
    type: NotificationTemplateType.ORDER_CONFIRMATION,
    version: 1,
    kind: "order.placed",
    recipient_rule: NotificationRecipientRule.ORDER_BUYER,
    recipient_role: NotificationRecipientRole.BUYER,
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
] as const satisfies readonly NotificationTemplate[];

export type NotificationKind =
  (typeof NOTIFICATION_TEMPLATE_CATALOG)[number]["kind"];

const latestTemplate = (kind: NotificationKind): NotificationTemplate =>
  (NOTIFICATION_TEMPLATE_CATALOG as readonly NotificationTemplate[])
    .filter((entry) => entry.kind === kind)
    .reduce((latest, entry) => (entry.version > latest.version ? entry : latest));

/** The latest template of each kind, which new envelopes use. */
export const NOTIFICATION_TEMPLATES: Record<
  NotificationKind,
  NotificationTemplate
> = {
  "approval.requested": latestTemplate("approval.requested"),
  "order.placed": latestTemplate("order.placed"),
};

export const NOTIFICATION_KINDS = Object.keys(
  NOTIFICATION_TEMPLATES
) as NotificationKind[];

/** The template reference that a new envelope of the kind carries. */
export const notificationTemplateRef = (
  kind: NotificationKind
): NotificationTemplateRef => ({
  type: NOTIFICATION_TEMPLATES[kind].type,
  version: NOTIFICATION_TEMPLATES[kind].version,
});

/**
 * A deliverable address: one `@` between a non-empty local part and a domain
 * with a dot, no white space and at most 254 characters. The provider (N2)
 * applies its own checks.
 */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const isNotificationEmail = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 254 && EMAIL.test(value);

/** The comparison key of one address, so each address gets one envelope. */
export const notificationEmailKey = (email: string) =>
  email.trim().toLowerCase();
