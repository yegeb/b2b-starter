import type { ExecArgs } from "@medusajs/framework/types";
import { MedusaError } from "@medusajs/framework/utils";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
} from "../modules/publication";

/**
 * Operator replay of publication intents (CMPE 48A task E4).
 *
 *   pnpm medusa exec ./src/scripts/replay-publication-intents.ts failed <event_id>...
 *   pnpm medusa exec ./src/scripts/replay-publication-intents.ts all-failed
 *   pnpm medusa exec ./src/scripts/replay-publication-intents.ts published <event_id>...
 *
 * The first argument selects the rows. `medusa exec` refuses options, so the
 * script takes a mode word instead:
 *
 * - `failed`: the named `failed` rows.
 * - `all-failed`: every `failed` row.
 * - `published`: the named `failed` or `published` rows.
 *
 * The script sets the selected rows back to `pending` with a new attempt
 * budget. A worker publisher then sends each envelope again with the same
 * event ID, and a consumer that has a receipt for it drops it. Fix the cause
 * of a failure before the replay, or the row fails again.
 *
 * It prints one `PUBLICATION_REPLAY` JSON line with the previous status,
 * attempts, redacted error and message ID of each replayed row, and the
 * requested event IDs that it skipped. The line holds no envelope content.
 */
export const REPLAY_MODES = ["failed", "all-failed", "published"] as const;

export default async function replayPublicationIntents({
  container,
  args = [],
}: ExecArgs) {
  const [mode, ...eventIds] = args;
  if (!(REPLAY_MODES as readonly string[]).includes(mode)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `The first argument must be ${REPLAY_MODES.join(", ")}`
    );
  }
  if (mode === "all-failed" && eventIds.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "all-failed takes no event IDs"
    );
  }
  const publication =
    container.resolve<PublicationModuleService>(PUBLICATION_MODULE);
  const result = await publication.replayPublicationIntents({
    eventIds,
    allFailed: mode === "all-failed",
    includePublished: mode === "published",
  });
  console.log(
    `PUBLICATION_REPLAY ${JSON.stringify({ pid: process.pid, mode, ...result })}`
  );
}
