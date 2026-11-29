import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys, Modules } from "@medusajs/framework/utils";
import { reconcilePublicationSources } from "../workflows/publication/reconcile-pass";

/**
 * Worker reconciliation pass for publication intents (CMPE 48A task E2).
 *
 * Medusa runs scheduled jobs only in `worker` and `shared` processes. Every
 * minute the job stages each intent that a crashed request or a failed
 * subscriber left missing. One lock lets only one pass run at a time across
 * the workers that share Redis.
 *
 * Set `PUBLICATION_RECONCILIATION_JOB=off` to stop the scheduled pass in one
 * process, for example in a test that runs the passes itself.
 */
export const PUBLICATION_RECONCILIATION_JOB_ENV =
  "PUBLICATION_RECONCILIATION_JOB";

export const PUBLICATION_RECONCILIATION_LOCK_KEY =
  "publication-reconciliation-pass";

export function isPublicationReconciliationJobEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[PUBLICATION_RECONCILIATION_JOB_ENV]?.trim() !== "off";
}

export default async function reconcilePublicationIntentsJob(
  container: MedusaContainer
) {
  if (!isPublicationReconciliationJobEnabled()) {
    return;
  }
  const locking = container.resolve(Modules.LOCKING);
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  let acquired = false;
  try {
    await locking.execute(
      PUBLICATION_RECONCILIATION_LOCK_KEY,
      async () => {
        acquired = true;
        await reconcilePublicationSources(container);
      },
      { timeout: 1 }
    );
  } catch (error) {
    if (!acquired) {
      logger.info(
        "Publication reconciliation skipped: another pass is running"
      );
      return;
    }
    throw error;
  }
}

export const config = {
  name: "reconcile-publication-intents",
  schedule: "* * * * *",
};
