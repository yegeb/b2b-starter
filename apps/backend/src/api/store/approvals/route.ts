import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { ApprovalType } from "../../../types/approval";
import { StoreGetApprovalsType } from "./validators";

export const GET = async (
  req: AuthenticatedMedusaRequest<StoreGetApprovalsType>,
  res: MedusaResponse
) => {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const { customer_id } = req.auth_context.app_metadata as {
    customer_id: string;
  };

  const {
    data: [customer],
  } = await query.graph({
    entity: "customer",
    fields: ["employee.company.id"],
    filters: { id: customer_id },
  });

  const companyId = customer?.employee?.company?.id as string;

  if (!companyId) {
    return res.json({ approvals: [], count: 0 });
  }

  const {
    data: [company],
  } = await query.graph({
    entity: "company",
    fields: ["carts.id"],
    filters: { id: companyId },
  });

  const cartIds = company?.carts?.flatMap((cart) => (cart ? [cart.id] : []));
  if (!cartIds?.length) {
    return res.json({ carts_with_approvals: [], count: 0 });
  }

  const { status } = req.validatedQuery || {};

  const { data: approvalStatuses, metadata } = await query.graph({
    entity: "approval_status",
    pagination: req.queryConfig.pagination,
    fields: ["*", "cart.approvals.id"],
    filters: { cart_id: cartIds, ...(status ? { status } : {}) },
  });

  const approvalIds = approvalStatuses
    .flatMap((approvalStatus) =>
      approvalStatus.cart?.approvals?.map((approval) => approval?.id)
    )
    .filter(Boolean) as string[];

  if (!approvalIds.length) {
    return res.json({ carts_with_approvals: [], count: 0 });
  }

  const { data: approvals } = await query.graph({
    entity: "approval",
    fields: ["*"],
    filters: {
      id: approvalIds,
      type: ApprovalType.ADMIN as any,
    },
  });

  const approvalsByCart = new Map<string, typeof approvals>();
  for (const approval of approvals) {
    const cartApprovals = approvalsByCart.get(approval.cart_id) ?? [];
    cartApprovals.push(approval);
    approvalsByCart.set(approval.cart_id, cartApprovals);
  }

  const matchingCartIds = cartIds.filter((id) => approvalsByCart.has(id));
  if (!matchingCartIds.length) {
    return res.json({ carts_with_approvals: [], count: 0 });
  }

  const { data: carts } = await query.graph({
    entity: "cart",
    fields: [
      "*",
      "approval_status.*",
      "company.approval_settings.*",
      "company.*",
      "items.*",
      "completed_at",
    ],
    filters: { id: matchingCartIds },
  });

  // Keep the company cart order exposed by the approval list.
  const cartsById = new Map(carts.map((cart) => [cart.id, cart]));
  const cartsWithAdminApprovals = matchingCartIds.flatMap((id) => {
    const cart = cartsById.get(id);
    return cart ? [{ ...cart, approvals: approvalsByCart.get(id) }] : [];
  });

  if (!cartsWithAdminApprovals.length) {
    return res.json({ carts_with_approvals: [], count: 0 });
  }

  res.json({
    carts_with_approvals: cartsWithAdminApprovals,
    ...metadata,
  });
};
