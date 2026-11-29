import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { APPROVAL_MODULE } from "../../../modules/approval";
import { IApprovalModuleService } from "../../../types";

export const deleteApprovalsStep = createStep(
  "delete-approvals",
  async (input: string[], { container }) => {
    const approvalModule =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    await approvalModule.softDeleteApprovals(input);

    return new StepResponse(undefined, input);
  },
  async (approvalIds: string[] | undefined, { container }) => {
    // The engine also runs this compensation after the step's own invoke
    // fails, and passes no input then.
    if (!approvalIds?.length) {
      return;
    }

    const approvalModule =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);

    await approvalModule.restoreApprovals(approvalIds);
  }
);
