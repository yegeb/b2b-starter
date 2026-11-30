import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, MathBN } from "@medusajs/framework/utils";
import {
  ApprovalRequestedSubject,
  approvalRequestedIntents,
  isNotificationEmail,
  notificationEmailKey,
  OrderPlacedSubject,
  orderPlacedIntents,
  PublicationStageInput,
} from "../../modules/publication";

/**
 * Notification recipient resolution (CMPE 48A task N1).
 *
 * The worker reads the authoritative records of one committed effect and
 * builds its stage inputs: one envelope for each recipient, or one
 * `unrouted` record. The approval workflow, the order.placed subscriber and
 * the reconciliation pass all call these functions, and the publication
 * store keeps the rows of the first call for each business event.
 * `modules/publication/notifications.ts` describes the rules.
 *
 * Nothing here logs a recipient. A routing detail names the rule only.
 */

type Query = {
  graph: (config: Record<string, unknown>) => Promise<{ data: any[] }>;
};

const query = (container: MedusaContainer) =>
  container.resolve(ContainerRegistrationKeys.QUERY) as unknown as Query;

/** A money amount in major units as a plain decimal string. */
const decimal = (value: unknown) =>
  MathBN.convert((value ?? 0) as number).toFixed();

const itemCount = (items: { quantity?: unknown }[] | null | undefined) =>
  (items ?? []).reduce(
    (sum, item) => sum + MathBN.convert((item?.quantity ?? 0) as number).toNumber(),
    0
  );

export const ApprovalRoutingDetail = {
  NO_COMPANY: "the cart has no company",
  NO_ADMIN:
    "the company has no admin employee whose customer has a deliverable e-mail address",
} as const;

export const OrderRoutingDetail = {
  NO_CUSTOMER: "the order has no customer",
  NO_EMAIL: "the order has no deliverable e-mail address",
} as const;

type AdminCandidate = {
  customer?: { id?: string | null; email?: string | null } | null;
};

/**
 * The distinct company admins with a deliverable address, ordered by
 * customer ID. Two employees of one customer, or two customers with one
 * address, give one recipient: the first in that order.
 */
export const companyAdminRecipients = (employees: AdminCandidate[]) => {
  const candidates = employees
    .map((employee) => employee.customer)
    .filter(
      (customer): customer is { id: string; email: string } =>
        typeof customer?.id === "string" && isNotificationEmail(customer.email)
    )
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const ids = new Set<string>();
  const emails = new Set<string>();
  const recipients: { id: string; email: string }[] = [];
  for (const { id, email } of candidates) {
    const key = notificationEmailKey(email);
    if (ids.has(id) || emails.has(key)) {
      continue;
    }
    ids.add(id);
    emails.add(key);
    recipients.push({ id, email });
  }
  return recipients;
};

/**
 * The stage inputs of one committed, linked, pending Admin approval. The
 * recipients are the admin employees of the company that the approval's cart
 * is linked to, which is the company whose approval settings created it.
 */
export async function resolveApprovalRequested(
  container: MedusaContainer,
  approval: Omit<ApprovalRequestedSubject, "company_id">
): Promise<PublicationStageInput[]> {
  const {
    data: [cart],
  } = await query(container).graph({
    entity: "cart",
    fields: [
      "id",
      "currency_code",
      "total",
      "items.quantity",
      "company.id",
      "company.name",
    ],
    filters: { id: approval.cart_id },
  });
  const company: { id: string; name: string } | undefined =
    cart?.company ?? undefined;
  if (!company?.id) {
    return approvalRequestedIntents({
      approval: { ...approval, company_id: null },
      recipients: [],
      unroutedDetail: ApprovalRoutingDetail.NO_COMPANY,
    });
  }

  const { data: admins } = await query(container).graph({
    entity: "employee",
    fields: ["id", "is_admin", "customer.id", "customer.email"],
    filters: { company_id: company.id, is_admin: true },
  });
  return approvalRequestedIntents({
    approval: { ...approval, company_id: company.id },
    recipients: companyAdminRecipients(
      (admins as (AdminCandidate & { is_admin?: boolean })[]).filter(
        (employee) => employee.is_admin === true
      )
    ),
    content: {
      company_name: company.name,
      item_count: itemCount(cart.items),
      total: decimal(cart.total),
      currency_code: cart.currency_code,
    },
    unroutedDetail: ApprovalRoutingDetail.NO_ADMIN,
  });
}

/** The committed order fields that the buyer rule and the template read. */
export const ORDER_NOTIFICATION_FIELDS = [
  "id",
  "created_at",
  "is_draft_order",
  "status",
  "email",
  "customer_id",
  "display_id",
  "currency_code",
  "total",
  "items.quantity",
];

/**
 * The stage inputs of one order placed from a cart. The recipient is the
 * order's customer at the address that the order committed.
 */
export const orderPlacedStageInputs = (
  order: OrderPlacedSubject & {
    email?: string | null;
    customer_id?: string | null;
    display_id: number;
    currency_code: string;
    total: unknown;
    items?: { quantity?: unknown }[] | null;
  }
): PublicationStageInput[] => {
  const unroutedDetail = !order.customer_id
    ? OrderRoutingDetail.NO_CUSTOMER
    : OrderRoutingDetail.NO_EMAIL;
  return orderPlacedIntents({
    order,
    buyer:
      order.customer_id && isNotificationEmail(order.email)
        ? { id: order.customer_id, email: order.email }
        : null,
    content: {
      order_display_id: order.display_id,
      item_count: itemCount(order.items),
      total: decimal(order.total),
      currency_code: order.currency_code,
    },
    unroutedDetail,
  });
};
