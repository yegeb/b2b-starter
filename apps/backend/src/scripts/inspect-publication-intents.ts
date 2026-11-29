import type { ExecArgs } from "@medusajs/framework/types";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
} from "../modules/publication";

/**
 * Print the publication intents and the reconciliation checkpoints as one JSON
 * line. An envelope holds business IDs and a time only.
 *
 *   pnpm medusa exec ./src/scripts/inspect-publication-intents.ts
 */
export default async function inspectPublicationIntents({
  container,
}: ExecArgs) {
  const publication =
    container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
  const intents = await publication.listPublicationIntents(
    {},
    { order: { created_at: "ASC" } }
  );
  const checkpoints = await publication.listReconciliationCheckpoints(
    {},
    { order: { source: "ASC" } }
  );
  console.log(
    `PUBLICATION_INTENTS ${JSON.stringify({
      pid: process.pid,
      intents: intents.map(
        ({ id, event_id, topic, kind, status, envelope }) => ({
          id,
          event_id,
          topic,
          kind,
          status,
          envelope,
        })
      ),
      checkpoints: checkpoints.map(
        ({ source, reconciled_until, covered_from }) => ({
          source,
          reconciled_until,
          covered_from,
        })
      ),
    })}`
  );
}
