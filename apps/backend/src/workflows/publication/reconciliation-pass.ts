/** A committed link row that marks the end of one transition's writes. */
export type CommitMarker = {
  /** The link row ID. */
  id: string;
  created_at: Date;
  /** The approval or order ID. */
  subject_id: string;
  cart_id: string;
};

export type ReconcileOutcome =
  | "staged"
  | "unrouted"
  | "existing"
  | "ineligible"
  | "in_flight";

/**
 * Worker reconciliation pass (CMPE 48A task E2). This file holds the paging
 * rules without Medusa dependencies. `reconcile-pass.ts` connects them to the
 * application container.
 *
 * A pass reads the commit markers of one source in creation order and stages
 * each missing intent. It starts at the stored checkpoint minus the overlap,
 * so it reads again a marker whose transaction committed after a later marker
 * was read. The store decides each business event once, so the repeated
 * reads are harmless. The pass
 * never starts before the checkpoint's coverage start, so the overlap cannot
 * reach records committed before the publication module was installed.
 *
 * After each page the pass moves the checkpoint to the last marker of the
 * decided prefix. A marker whose transition still holds the cart lock is
 * `in_flight`: it and every later marker stay above the checkpoint, so the
 * next pass reads them again. A worker that stops during a pass resumes after
 * the last stored page.
 */

/** Default number of markers per page. */
export const RECONCILIATION_PAGE_SIZE = 100;

/**
 * Default overlap. It must exceed the longest time between a marker's
 * `created_at` (its transaction start) and its commit.
 */
export const RECONCILIATION_OVERLAP_MS = 10 * 60 * 1000;

/** Default wait for a cart lock before a marker counts as `in_flight`. */
export const RECONCILIATION_LOCK_TIMEOUT_SECONDS = 1;

export type ReconciliationStats = Record<ReconcileOutcome, number> & {
  markers: number;
  pages: number;
  /** The stored checkpoint after the pass, or null when none exists. */
  reconciled_until: Date | null;
};

export type ReconciliationCheckpointState = {
  reconciledUntil: Date;
  /** The coverage start. A pass never reads a marker created before it. */
  coveredFrom: Date | null;
};

export type ReconciliationPassPorts = {
  loadCheckpoint(): Promise<ReconciliationCheckpointState | null>;
  saveCheckpoint(reconciledUntil: Date): Promise<Date>;
  listMarkers(from: Date | null, take: number): Promise<CommitMarker[]>;
  /** The business event ID of the marker's notification effect. */
  businessEventId(marker: CommitMarker): string;
  /** The subset of the business event IDs that already have rows. */
  existingBusinessEventIds(businessEventIds: string[]): Promise<Set<string>>;
  reconcile(marker: CommitMarker): Promise<ReconcileOutcome>;
};

export type ReconciliationPassOptions = {
  pageSize?: number;
  overlapMs?: number;
};

/**
 * Run one pass over the injected ports. Pages use keyset reads on
 * `created_at`: each page starts at the millisecond of the last marker read
 * and skips the markers of that millisecond that the pass has already read.
 * The read takes one extra row for each skipped marker, so a page always holds
 * new markers while any remain, even when many share one millisecond.
 */
export async function runReconciliationPass(
  ports: ReconciliationPassPorts,
  options: ReconciliationPassOptions = {}
): Promise<ReconciliationStats> {
  const pageSize = options.pageSize ?? RECONCILIATION_PAGE_SIZE;
  const overlapMs = options.overlapMs ?? RECONCILIATION_OVERLAP_MS;
  const stats: ReconciliationStats = {
    staged: 0,
    unrouted: 0,
    existing: 0,
    ineligible: 0,
    in_flight: 0,
    markers: 0,
    pages: 0,
    reconciled_until: null,
  };
  const checkpoint = await ports.loadCheckpoint();
  stats.reconciled_until = checkpoint?.reconciledUntil ?? null;
  // The overlap reads late commits again, but never before the coverage start.
  const start = checkpoint
    ? new Date(
        Math.max(
          checkpoint.reconciledUntil.getTime() - overlapMs,
          checkpoint.coveredFrom?.getTime() ?? Number.NEGATIVE_INFINITY
        )
      )
    : null;

  let cursor: { at: number; read: Set<string> } | null = null;
  let blocked = false;
  for (;;) {
    const take = pageSize + (cursor?.read.size ?? 0);
    const page = await ports.listMarkers(
      cursor ? new Date(cursor.at) : start,
      take
    );
    stats.pages++;
    const fresh = page.filter(
      (marker) =>
        !cursor ||
        marker.created_at.getTime() !== cursor.at ||
        !cursor.read.has(marker.id)
    );
    // A marker whose business event has rows needs no lock and no read of
    // its records.
    const existing = fresh.length
      ? await ports.existingBusinessEventIds(fresh.map(ports.businessEventId))
      : new Set<string>();
    let decided: Date | null = null;
    for (const marker of fresh) {
      const at = marker.created_at.getTime();
      const outcome = existing.has(ports.businessEventId(marker))
        ? "existing"
        : await ports.reconcile(marker);
      stats[outcome]++;
      stats.markers++;
      if (outcome === "in_flight") {
        blocked = true;
      } else if (!blocked) {
        decided = marker.created_at;
      }
      if (cursor && at === cursor.at) {
        cursor.read.add(marker.id);
      } else {
        cursor = { at, read: new Set([marker.id]) };
      }
    }
    if (decided) {
      stats.reconciled_until = await ports.saveCheckpoint(decided);
    }
    if (page.length < take) {
      return stats;
    }
  }
}
