import type { ExecArgs } from "@medusajs/framework/types";
import { MedusaError } from "@medusajs/framework/utils";
import {
  PUBLICATION_MODULE,
  PublicationModuleService,
  type PublicationOutboxTable,
  type ReplayedPublicationIntent,
  type ReplayPublicationIntentsInput,
} from "../modules/publication";
import { QUOTE_MODULE } from "../modules/quote";
import type QuoteModuleService from "../modules/quote/service";

/**
 * Operator replay of publication intents (CMPE 48A tasks E4 and Q1).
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
 * Approval and order intents are rows of `publication_intent`. Quote document
 * requests (`quote-<quote_id>-sent-r<revision>`) are rows of `quote_revision`
 * in the quote module. The script sends each event ID to the table of its
 * kind, and `all-failed` replays the failed rows of both tables.
 *
 * The script sets the selected rows back to `pending` with a new attempt
 * budget. A worker publisher then sends each envelope again with the same
 * event ID, and a consumer that has a receipt for it drops it. Fix the cause
 * of a failure before the replay, or the row fails again.
 *
 * It prints one `PUBLICATION_REPLAY` JSON line with the table, previous
 * status, attempts, redacted error and message ID of each replayed row, and
 * the requested event IDs that it skipped. The line holds no envelope
 * content.
 */
export const REPLAY_MODES = ["failed", "all-failed", "published"] as const;

/** The outbox table of one event ID. */
export const replayTableOf = (eventId: string): PublicationOutboxTable =>
  eventId.startsWith("quote-") ? "quote_revision" : "publication_intent";

type ReplayStore = {
  replayPublicationIntents(
    input: ReplayPublicationIntentsInput
  ): Promise<{ replayed: ReplayedPublicationIntent[]; skipped: string[] }>;
};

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
  if (mode !== "all-failed" && !eventIds.length) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Name the event IDs to replay, or replay all failed rows"
    );
  }
  const stores: Record<PublicationOutboxTable, ReplayStore> = {
    publication_intent:
      container.resolve<PublicationModuleService>(PUBLICATION_MODULE),
    quote_revision: container.resolve<QuoteModuleService>(QUOTE_MODULE),
  };

  const replayed: (ReplayedPublicationIntent & {
    table: PublicationOutboxTable;
  })[] = [];
  const skipped: string[] = [];
  for (const table of Object.keys(stores) as PublicationOutboxTable[]) {
    const selected = eventIds.filter((id) => replayTableOf(id) === table);
    if (mode !== "all-failed" && !selected.length) {
      continue;
    }
    const result = await stores[table].replayPublicationIntents({
      eventIds: selected,
      allFailed: mode === "all-failed",
      includePublished: mode === "published",
    });
    replayed.push(...result.replayed.map((row) => ({ ...row, table })));
    skipped.push(...result.skipped);
  }

  console.log(
    `PUBLICATION_REPLAY ${JSON.stringify({
      pid: process.pid,
      mode,
      replayed: replayed.sort((a, b) =>
        a.event_id < b.event_id ? -1 : a.event_id > b.event_id ? 1 : 0
      ),
      skipped: eventIds.filter((id) => skipped.includes(id)),
    })}`
  );
}
