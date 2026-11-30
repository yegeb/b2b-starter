import {
  approvalRequestedIntents,
  orderPlacedIntents,
  OrderPlacedEnvelope,
  ApprovalRequestedEnvelope,
  PublicationIntentInput,
} from "../../../modules/publication";

/**
 * Synthetic notification intents for tests that need a valid envelope and
 * not a resolved recipient (CMPE 48A task N1). The recipient and the content
 * are fixed synthetic values.
 */

export const SYNTHETIC_BUYER = {
  id: "cus_synthetic01",
  email: "buyer@example.test",
};

export const SYNTHETIC_ORDER_CONTENT = {
  order_display_id: 1,
  item_count: 1,
  total: "59",
  currency_code: "eur",
};

/** The buyer's envelope of one placed order. */
export const orderPlacedIntent = (
  order: { id: string; cart_id: string; created_at: Date | string },
  buyer: { id: string; email: string } = SYNTHETIC_BUYER
) =>
  orderPlacedIntents({
    order,
    buyer,
    content: SYNTHETIC_ORDER_CONTENT,
    unroutedDetail: "unused",
  })[0] as PublicationIntentInput<OrderPlacedEnvelope>;

/** The envelope of one company admin for one approval request. */
export const approvalRequestedIntent = (
  approval: {
    id: string;
    cart_id: string;
    company_id?: string;
    created_at: Date | string;
  },
  admin: { id: string; email: string } = {
    id: "cus_syntheticadmin01",
    email: "approver@example.test",
  }
) =>
  approvalRequestedIntents({
    approval: { company_id: "comp_synthetic01", ...approval },
    recipients: [admin],
    content: {
      company_name: "Synthetic Company",
      item_count: 1,
      total: "59",
      currency_code: "eur",
    },
    unroutedDetail: "unused",
  })[0] as PublicationIntentInput<ApprovalRequestedEnvelope>;
