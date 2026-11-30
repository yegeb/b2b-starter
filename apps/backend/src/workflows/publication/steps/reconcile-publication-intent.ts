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
  /** The business event of an eligible subject. */
  business_event_id?: string;
  /** The rows of that business event that this run staged. */
  staged_event_ids?: string[];
};

export const reconcilePublicationIntentStepId =
  "reconcile-publication-intent-step";

/**
 * Stage the notification effect of one subject from its committed records.
 *
 * The step finds the subject's commit marker and takes the cart lock that the
 * business workflow holds until it completes or compensates. Under that lock
 * it reads the records, resolves the recipients and stages one envelope for
 * each recipient, or the `unrouted` record, when the transition is eligible.
 * The outcome is `staged`, `unrouted`, or `existing` when an earlier run
 * decided the business event. A lock that stays held past the timeout means
 * that the transition is still in progress, so the step reports `in_flight`
 * and changes nothing.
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
    let result: ReconcilePublicationIntentResult & { staged_ids?: string[] };
    try {
      result = await locking.execute(
        marker.cart_id,
        async () => {
          acquired = true;
          const inputs = await source.qualify(container, marker);
          if (!inputs) {
            return { outcome: "ineligible" as const };
          }
          const { staged } = await publication.stagePublicationIntents(inputs);
          const business_event_id = source.businessEventId(marker.subject_id);
          return {
            outcome: !staged.length
              ? ("existing" as const)
              : staged.some((row) => row.status === "unrouted")
              ? ("unrouted" as const)
              : ("staged" as const),
            business_event_id,
            staged_event_ids: staged.map((row) => row.event_id),
            staged_ids: staged.map((row) => row.id),
          };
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

    const { staged_ids, ...response } = result;
    return new StepResponse<ReconcilePublicationIntentResult, string[]>(
      response,
      staged_ids ?? []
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
