import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
  PublicationStageInput,
  StagedPublicationIntents,
} from "../../../modules/publication";

export const stagePublicationIntentsStepId = "stage-publication-intents";

/**
 * Stage durable publication intents in one publication module transaction.
 * A business event that has rows is left unchanged. Compensation deletes
 * only the rows that this step inserted.
 */
export const stagePublicationIntentsStep = createStep(
  stagePublicationIntentsStepId,
  async (intents: PublicationStageInput[], { container }) => {
    const publication =
      container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
    const result: StagedPublicationIntents =
      await publication.stagePublicationIntents(intents);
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
