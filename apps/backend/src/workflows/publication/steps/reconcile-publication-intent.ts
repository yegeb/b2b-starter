import { Modules } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import {
  PUBLICATION_MODULE,
  PublicationModuleKind,
  PublicationModuleService,
} from "../../../modules/publication";
import type { ReconcileOutcome } from "../reconciliation-pass";
import { RECONCILIATION_SOURCES } from "../sources";

export type ReconcilePublicationIntentInput = {
  source: PublicationModuleKind;
  /** The approval or order ID. */
  subject_id: string;
  /** How long to wait for the cart lock before reporting `in_flight`. */
  lock_timeout_seconds: number;
};

export type { ReconcileOutcome };

export type ReconcilePublicationIntentResult = {
  outcome: ReconcileOutcome;
  event_id?: string;
};

export const reconcilePublicationIntentStepId =
  "reconcile-publication-intent-step";

/**
 * Stage the intent of one subject from its committed records.
 *
 * The step finds the subject's commit marker and takes the cart lock that the
 * business workflow holds until it completes or compensates. Under that lock
 * it reads the records and stages the intent when the transition is eligible.
 * A lock that stays held past the timeout means that the transition is still
 * in progress, so the step reports `in_flight` and changes nothing.
 */
export const reconcilePublicationIntentStep = createStep(
  reconcilePublicationIntentStepId,
  async (input: ReconcilePublicationIntentInput, { container }) => {
    const source = RECONCILIATION_SOURCES[input.source];
    const marker = await source.findMarker(container, input.subject_id);
    if (!marker) {
      return new StepResponse<ReconcilePublicationIntentResult, string[]>(
        { outcome: "ineligible" },
        []
      );
    }

    const locking = container.resolve(Modules.LOCKING);
    const publication =
      container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
    let acquired = false;
    let result: ReconcilePublicationIntentResult & { staged_id?: string };
    try {
      result = await locking.execute(
        marker.cart_id,
        async () => {
          acquired = true;
          const intent = await source.qualify(container, marker);
          if (!intent) {
            return { outcome: "ineligible" as const };
          }
          const { staged } = await publication.stagePublicationIntents([
            intent,
          ]);
          return staged.length
            ? {
                outcome: "staged" as const,
                event_id: intent.event_id,
                staged_id: staged[0].id,
              }
            : { outcome: "existing" as const, event_id: intent.event_id };
        },
        { timeout: input.lock_timeout_seconds }
      );
    } catch (error) {
      if (!acquired) {
        return new StepResponse<ReconcilePublicationIntentResult, string[]>(
          { outcome: "in_flight" },
          []
        );
      }
      throw error;
    }

    const { staged_id, ...response } = result;
    return new StepResponse<ReconcilePublicationIntentResult, string[]>(
      response,
      staged_id ? [staged_id] : []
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
