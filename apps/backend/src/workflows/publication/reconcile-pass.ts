import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  PUBLICATION_MODULE,
  PUBLICATION_MODULE_KINDS,
  PublicationModuleKind,
  PublicationModuleService,
} from "../../modules/publication";
import {
  ReconciliationPassOptions,
  ReconciliationStats,
  RECONCILIATION_LOCK_TIMEOUT_SECONDS,
  runReconciliationPass,
} from "./reconciliation-pass";
import { RECONCILIATION_SOURCES } from "./sources";
import { reconcilePublicationIntentWorkflow } from "./workflows/reconcile-publication-intent";

/**
 * Worker reconciliation pass wiring (CMPE 48A task E2). See
 * `reconciliation-pass.ts` for the paging rules.
 */

/** Run one pass for one source against the application container. */
export async function reconcilePublicationSource(
  container: MedusaContainer,
  sourceName: PublicationModuleKind,
  options: ReconciliationPassOptions & { lockTimeoutSeconds?: number } = {}
): Promise<ReconciliationStats> {
  const source = RECONCILIATION_SOURCES[sourceName];
  const publication =
    container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
  const lockTimeoutSeconds =
    options.lockTimeoutSeconds ?? RECONCILIATION_LOCK_TIMEOUT_SECONDS;

  return runReconciliationPass(
    {
      loadCheckpoint: async () => {
        const [checkpoint] = await publication.listReconciliationCheckpoints({
          source: sourceName,
        });
        return checkpoint
          ? {
              reconciledUntil: new Date(checkpoint.reconciled_until),
              coveredFrom: checkpoint.covered_from
                ? new Date(checkpoint.covered_from)
                : null,
            }
          : null;
      },
      saveCheckpoint: (reconciledUntil) =>
        publication.advanceReconciliationCheckpoint(
          sourceName,
          reconciledUntil
        ),
      listMarkers: (from, take) => source.listMarkers(container, from, take),
      businessEventId: (marker) => source.businessEventId(marker.subject_id),
      existingBusinessEventIds: async (businessEventIds) =>
        new Set(
          (
            await publication.listPublicationIntents(
              { business_event_id: businessEventIds },
              { select: ["business_event_id"], withDeleted: true }
            )
          ).map((intent) => intent.business_event_id)
        ),
      reconcile: async (marker) => {
        const { result } = await reconcilePublicationIntentWorkflow(
          container
        ).run({
          input: {
            source: sourceName,
            subject_id: marker.subject_id,
            lock_timeout_seconds: lockTimeoutSeconds,
          },
        });
        return result.outcome;
      },
    },
    options
  );
}

/** Run one pass for every source and log one summary line per source. */
export async function reconcilePublicationSources(
  container: MedusaContainer,
  options: ReconciliationPassOptions & { lockTimeoutSeconds?: number } = {}
): Promise<Record<PublicationModuleKind, ReconciliationStats>> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const results = {} as Record<PublicationModuleKind, ReconciliationStats>;
  for (const sourceName of PUBLICATION_MODULE_KINDS) {
    const stats = await reconcilePublicationSource(
      container,
      sourceName,
      options
    );
    results[sourceName] = stats;
    logger.info(
      `Publication reconciliation source=${sourceName} markers=${stats.markers} ` +
        `staged=${stats.staged} unrouted=${stats.unrouted} existing=${stats.existing} ` +
        `ineligible=${stats.ineligible} ` +
        `in_flight=${stats.in_flight} reconciled_until=${
          stats.reconciled_until?.toISOString() ?? "none"
        }`
    );
  }
  return results;
}
