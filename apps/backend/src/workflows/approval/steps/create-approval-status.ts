import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { APPROVAL_MODULE } from "../../../modules/approval";
import { ApprovalStatusType, IApprovalModuleService } from "../../../types";

export const createApprovalStatusStep = createStep(
  "create-approval-status",
  async (cartIds: string[], { container }) => {
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const approvalModuleService =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    const {
      data: [existingApprovalStatus],
    } = await query.graph({
      entity: "approval_status",
      fields: ["*"],
      filters: {
        cart_id: cartIds[0],
      },
    });

    if (existingApprovalStatus) {
      const [approvalStatus] =
        await approvalModuleService.updateApprovalStatuses([
          {
            id: existingApprovalStatus.id,
            status: ApprovalStatusType.PENDING,
          },
        ]);

      return new StepResponse(approvalStatus, {
        previous: {
          id: existingApprovalStatus.id,
          status: existingApprovalStatus.status as ApprovalStatusType,
        },
      });
    }

    const approvalStatusesToCreate = cartIds.map((cartId) => ({
      cart_id: cartId,
      status: ApprovalStatusType.PENDING,
    }));

    const [approvalStatus] = await approvalModuleService.createApprovalStatuses(
      approvalStatusesToCreate
    );

    return new StepResponse(approvalStatus, {
      createdIds: [approvalStatus.id],
    });
  },
  async (
    compensation: {
      previous?: { id: string; status: ApprovalStatusType };
      createdIds?: string[];
    },
    { container }
  ) => {
    if (!compensation) {
      return;
    }

    const approvalModuleService =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    if (compensation.previous) {
      await approvalModuleService.updateApprovalStatuses([
        compensation.previous,
      ]);
    } else if (compensation.createdIds?.length) {
      await approvalModuleService.deleteApprovalStatuses(
        compensation.createdIds
      );
    }
  }
);
