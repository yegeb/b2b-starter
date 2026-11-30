import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
  PublicationStageInput,
  StagedPublicationIntents,
} from "../../../modules/publication";
import {
  ApprovalStatusType,
  ApprovalType,
  ModuleApproval,
} from "../../../types";
import { resolveApprovalRequested } from "../notification-recipients";

export const stageApprovalNotificationsStepId = "stage-approval-notifications";

/**
 * Resolve the recipients of the pending Admin-type approvals that a request
 * created and stage their notification rows in one publication module
 * transaction (CMPE 48A task N1). Company approvers receive notifications for
 * Admin-type approvals only.
 *
 * One step resolves and stages, so the resolved addresses never become a step
 * result that the workflow engine stores. The result holds IDs only.
 * Compensation deletes only the rows that this step inserted.
 */
export const stageApprovalNotificationsStep = createStep(
  stageApprovalNotificationsStepId,
  async (approvals: ModuleApproval | ModuleApproval[], { container }) => {
    const eligible = (Array.isArray(approvals) ? approvals : [approvals]).filter(
      (approval) =>
        approval.type === ApprovalType.ADMIN &&
        approval.status === ApprovalStatusType.PENDING
    );
    const inputs: PublicationStageInput[] = [];
    for (const approval of eligible) {
      inputs.push(
        ...(await resolveApprovalRequested(container, {
          id: approval.id,
          cart_id: approval.cart_id,
          created_at: (approval as ModuleApproval & { created_at: Date })
            .created_at,
        }))
      );
    }
    const publication =
      container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
    const result: StagedPublicationIntents =
      await publication.stagePublicationIntents(inputs);
    return new StepResponse(
      result,
      result.staged.map((row) => row.id)
    );
  },
  async (stagedIds: string[] | undefined, { container }) => {
    if (!stagedIds?.length) {
      return;
    }
    const publication =
      container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
    await publication.deletePublicationIntents(stagedIds);
  }
);
