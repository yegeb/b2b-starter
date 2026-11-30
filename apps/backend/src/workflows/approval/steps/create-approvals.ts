import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { APPROVAL_MODULE } from "../../../modules/approval";
import {
  ApprovalStatusType,
  ApprovalType,
  IApprovalModuleService,
  ModuleCreateApproval,
} from "../../../types";

export const createApprovalStep = createStep(
  "create-approval",
  async (
    input:
      | Omit<ModuleCreateApproval, "type">
      | Omit<ModuleCreateApproval, "type">[],
    { container }
  ) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY);

    const approvalData = Array.isArray(input) ? input : [input];

    const {
      data: [cart],
    } = await query.graph(
      {
        entity: "cart",
        fields: [
          "id",
          "approvals.*",
          "approval_status.*",
          "company.id",
          "company.approval_settings.*",
        ],
        filters: {
          id: approvalData[0].cart_id,
        },
      },
      {
        throwIfKeyNotFound: true,
      }
    );

    // The cart creation hook links the company that the cart metadata names,
    // so only the requester's employee record proves company membership.
    // A request for another company's cart would reach that company's
    // approvers and admins (#142).
    const requesterIds = [
      ...new Set(approvalData.map((data) => data.created_by)),
    ];
    const { data: requesters } = await query.graph({
      entity: "customer",
      fields: ["id", "employee.company_id"],
      filters: { id: requesterIds },
    });
    const companyId = cart.company?.id;
    if (
      !companyId ||
      requesters.length !== requesterIds.length ||
      requesters.some(
        (requester) => requester.employee?.company_id !== companyId
      )
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Only an employee of the cart's company can request its approval"
      );
    }

    if (
      (cart.approval_status?.status as unknown as ApprovalStatusType) ===
      ApprovalStatusType.PENDING
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Cart already has a pending approval"
      );
    }

    if (
      (cart.approval_status?.status as unknown as ApprovalStatusType) ===
      ApprovalStatusType.APPROVED
    ) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "Cart is already approved"
      );
    }

    const { requires_admin_approval, requires_sales_manager_approval } =
      cart?.company?.approval_settings || {};

    const approvalsToCreate = [] as ModuleCreateApproval[];

    if (requires_admin_approval) {
      approvalsToCreate.push(
        ...approvalData.map((data) => ({
          ...data,
          type: ApprovalType.ADMIN,
        }))
      );
    }

    if (requires_sales_manager_approval) {
      approvalsToCreate.push(
        ...approvalData.map((data) => ({
          ...data,
          type: ApprovalType.SALES_MANAGER,
        }))
      );
    }

    if (approvalsToCreate.length === 0) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        "No enabled approval types found"
      );
    }

    const approvalModuleService =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    const approvals = await approvalModuleService.createApprovals(
      approvalsToCreate
    );

    return new StepResponse(
      approvals,
      approvals.map((approval) => approval.id)
    );
  },
  async (approvalIds: string[] | undefined, { container }) => {
    // A refused request, such as one for a cart that already has a pending
    // approval, also runs this compensation, without IDs. A delete without
    // IDs would match every approval.
    if (!approvalIds?.length) {
      return;
    }

    const approvalModuleService =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    await approvalModuleService.deleteApprovals(approvalIds);
  }
);
