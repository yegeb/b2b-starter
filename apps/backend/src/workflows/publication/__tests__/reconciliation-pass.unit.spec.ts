import {
  CommitMarker,
  ReconcileOutcome,
  ReconciliationPassPorts,
  runReconciliationPass,
} from "../reconciliation-pass";

/**
 * A fake marker table. Each marker keeps a microsecond time, as PostgreSQL
 * does, and the reads return it truncated to milliseconds, as a JavaScript
 * Date does. Reads order by the full time and then by ID.
 */
class FakeSource {
  rows: { id: string; micros: number }[] = [];
  checkpoint: Date | null = null;
  coveredFrom: Date | null = null;
  staged = new Set<string>();
  reconciled: string[] = [];
  reads: { from: Date | null; take: number }[] = [];
  inFlight = new Set<string>();
  /** Markers whose recipient rule finds no recipient. */
  unrouted = new Set<string>();
  failOn?: string;
  /** Runs after each read, to change the table during a pass. */
  afterRead?: (read: number) => void;

  add(id: string, micros: number) {
    this.rows.push({ id, micros });
    return this;
  }

  ports(): ReconciliationPassPorts {
    return {
      loadCheckpoint: async () =>
        this.checkpoint
          ? { reconciledUntil: this.checkpoint, coveredFrom: this.coveredFrom }
          : null,
      saveCheckpoint: async (until) => {
        if (!this.checkpoint || until > this.checkpoint) {
          this.checkpoint = until;
        }
        return this.checkpoint;
      },
      listMarkers: async (from, take) => {
        this.reads.push({ from, take });
        const page = this.rows
          .filter((row) => !from || row.micros >= from.getTime() * 1000)
          .sort((a, b) => a.micros - b.micros || a.id.localeCompare(b.id))
          .slice(0, take)
          .map(
            (row): CommitMarker => ({
              id: row.id,
              created_at: new Date(Math.floor(row.micros / 1000)),
              subject_id: row.id.replace("link_", "subject_"),
              cart_id: "cart_1",
            })
          );
        this.afterRead?.(this.reads.length);
        return page;
      },
      businessEventId: (marker) => `event-${marker.subject_id}`,
      existingBusinessEventIds: async (ids) =>
        new Set(ids.filter((id) => this.staged.has(id))),
      reconcile: async (marker): Promise<ReconcileOutcome> => {
        if (marker.id === this.failOn) {
          throw new Error("worker stopped");
        }
        this.reconciled.push(marker.id);
        if (this.inFlight.has(marker.id)) {
          return "in_flight";
        }
        const eventId = `event-${marker.subject_id}`;
        if (this.staged.has(eventId)) {
          return "existing";
        }
        this.staged.add(eventId);
        return this.unrouted.has(marker.id) ? "unrouted" : "staged";
      },
    };
  }
}

const at = (iso: string, extraMicros = 0) =>
  new Date(iso).getTime() * 1000 + extraMicros;

describe("runReconciliationPass", () => {
  it("reads every marker once when many share one millisecond", async () => {
    const source = new FakeSource();
    for (let i = 0; i < 7; i++) {
      source.add(
        `link_${String.fromCharCode(106 - i)}`,
        at("2026-11-29T10:00:00.005Z", 100 + i)
      );
    }
    source.add("link_late", at("2026-11-29T10:00:00.006Z"));

    const stats = await runReconciliationPass(source.ports(), { pageSize: 2 });

    expect([...source.reconciled].sort()).toEqual(
      source.rows.map((row) => row.id).sort()
    );
    expect(stats).toEqual(
      expect.objectContaining({ markers: 8, staged: 8, in_flight: 0 })
    );
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:00.006Z"));
  });

  it("counts a routing failure as decided and skips it on the next pass (N1)", async () => {
    const source = new FakeSource()
      .add("link_a", at("2026-11-29T10:00:00.000Z"))
      .add("link_b", at("2026-11-29T10:00:01.000Z"));
    source.unrouted.add("link_a");

    const first = await runReconciliationPass(source.ports());
    expect(first).toEqual(
      expect.objectContaining({ unrouted: 1, staged: 1, markers: 2 })
    );
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:01.000Z"));

    source.reconciled = [];
    const second = await runReconciliationPass(source.ports());
    expect(source.reconciled).toEqual([]);
    expect(second).toEqual(
      expect.objectContaining({ existing: 2, unrouted: 0, staged: 0 })
    );
  });

  it("starts at the checkpoint minus the overlap and skips staged markers", async () => {
    const source = new FakeSource()
      .add("link_old", at("2026-11-29T09:00:00.000Z"))
      .add("link_overlap", at("2026-11-29T09:55:00.000Z"))
      .add("link_new", at("2026-11-29T10:01:00.000Z"));
    source.checkpoint = new Date("2026-11-29T10:00:00.000Z");
    source.staged.add("event-subject_overlap");

    const stats = await runReconciliationPass(source.ports(), {
      overlapMs: 10 * 60 * 1000,
    });

    expect(source.reads[0].from).toEqual(new Date("2026-11-29T09:50:00.000Z"));
    expect(source.reconciled).toEqual(["link_new"]);
    expect(stats).toEqual(
      expect.objectContaining({ existing: 1, staged: 1, markers: 2 })
    );
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:01:00.000Z"));
  });

  it("never reads a marker created before the coverage start, also inside the overlap", async () => {
    const source = new FakeSource()
      .add("link_before", at("2026-11-29T09:55:00.000Z"))
      .add("link_after", at("2026-11-29T10:00:00.001Z"));
    source.checkpoint = new Date("2026-11-29T10:00:00.000Z");
    source.coveredFrom = new Date("2026-11-29T10:00:00.000Z");

    await runReconciliationPass(source.ports(), { overlapMs: 10 * 60 * 1000 });
    expect(source.reads[0].from).toEqual(new Date("2026-11-29T10:00:00.000Z"));
    expect(source.reconciled).toEqual(["link_after"]);

    // Once the checkpoint moves past the coverage start plus the overlap, the
    // overlap applies again.
    source.checkpoint = new Date("2026-11-29T11:00:00.000Z");
    source.reads = [];
    await runReconciliationPass(source.ports(), { overlapMs: 10 * 60 * 1000 });
    expect(source.reads[0].from).toEqual(new Date("2026-11-29T10:50:00.000Z"));
  });

  it("keeps an in-flight marker above the checkpoint and still stages later markers", async () => {
    const source = new FakeSource()
      .add("link_a", at("2026-11-29T10:00:01.000Z"))
      .add("link_b", at("2026-11-29T10:00:02.000Z"))
      .add("link_c", at("2026-11-29T10:00:03.000Z"));
    source.inFlight.add("link_b");

    const blocked = await runReconciliationPass(source.ports(), {
      pageSize: 1,
    });
    expect(blocked).toEqual(
      expect.objectContaining({ staged: 2, in_flight: 1 })
    );
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:01.000Z"));

    source.inFlight.clear();
    const released = await runReconciliationPass(source.ports(), {
      pageSize: 1,
      overlapMs: 0,
    });
    expect(released).toEqual(
      expect.objectContaining({ staged: 1, existing: 2, in_flight: 0 })
    );
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:03.000Z"));
  });

  it("resumes after the last stored page when a worker stops during a pass", async () => {
    const source = new FakeSource()
      .add("link_a", at("2026-11-29T10:00:01.000Z"))
      .add("link_b", at("2026-11-29T10:00:02.000Z"))
      .add("link_c", at("2026-11-29T10:00:03.000Z"))
      .add("link_d", at("2026-11-29T10:00:04.000Z"));
    source.failOn = "link_c";

    await expect(
      runReconciliationPass(source.ports(), { pageSize: 2 })
    ).rejects.toThrow("worker stopped");
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:02.000Z"));

    source.failOn = undefined;
    source.reconciled = [];
    await runReconciliationPass(source.ports(), { pageSize: 2, overlapMs: 0 });
    expect(source.reconciled).toEqual(["link_c", "link_d"]);
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:04.000Z"));
  });

  it("misses no marker when an earlier marker is removed during the pass", async () => {
    const source = new FakeSource();
    for (let i = 1; i <= 6; i++) {
      source.add(`link_${i}`, at(`2026-11-29T10:00:0${i}.000Z`));
    }
    // A compensated transition removes its marker after the first page.
    source.afterRead = (read) => {
      if (read === 1) {
        source.rows = source.rows.filter((row) => row.id !== "link_1");
      }
    };

    await runReconciliationPass(source.ports(), { pageSize: 2 });

    expect(source.reconciled).toEqual([
      "link_1",
      "link_2",
      "link_3",
      "link_4",
      "link_5",
      "link_6",
    ]);
  });

  it("reads a marker that committed late in the next pass through the overlap", async () => {
    const source = new FakeSource().add(
      "link_b",
      at("2026-11-29T10:00:05.000Z")
    );
    await runReconciliationPass(source.ports(), { overlapMs: 60_000 });
    expect(source.checkpoint).toEqual(new Date("2026-11-29T10:00:05.000Z"));

    // Its transaction started earlier, so its created_at is older.
    source.add("link_a", at("2026-11-29T10:00:01.000Z"));
    source.reconciled = [];
    await runReconciliationPass(source.ports(), { overlapMs: 60_000 });
    expect(source.reconciled).toEqual(["link_a"]);
  });

  it("stores no checkpoint when no marker exists", async () => {
    const source = new FakeSource();
    const stats = await runReconciliationPass(source.ports());
    expect(stats).toEqual({
      staged: 0,
      unrouted: 0,
      existing: 0,
      ineligible: 0,
      in_flight: 0,
      markers: 0,
      pages: 1,
      reconciled_until: null,
    });
    expect(source.reads).toEqual([{ from: null, take: 100 }]);
  });
});
