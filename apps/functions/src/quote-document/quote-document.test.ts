import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { readPdfText } from "../../test/pdf-text.ts";
import { pubSubCloudEvent, attributesOf } from "../../test/fixtures.ts";
import {
  A3_FIXTURE,
  A3_SNAPSHOT_HASH,
  fractionalSnapshot,
  quoteRequest,
} from "../../test/quote-fixtures.ts";
import { InMemoryObjectStore } from "../../test/object-store.ts";
import { readCurrentObject, type ObjectStore } from "../shared/cloud-storage.ts";
import type { QuoteDocumentRequestedEnvelope } from "../shared/contract.ts";
import type { TriggerLogEntry } from "../shared/trigger.ts";
import {
  documentKey,
  MAX_PDF_BYTES,
  MAX_STATUS_BYTES,
  QuoteDocumentStore,
  replaces,
  revisionOfEventId,
  statusKey,
  type DocumentStatus,
} from "./documents.ts";
import { formatAmount, formatQuantity, renderQuotePdf } from "./render.ts";
import { snapshotHash, type DocumentSnapshot } from "./snapshot.ts";
import { createQuoteDocumentTrigger } from "./trigger.ts";

const renderer = vi.hoisted(() => ({ calls: 0, fail: false, bytes: 0 }));

vi.mock("./render.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./render.ts")>();
  return {
    ...actual,
    renderQuotePdf: async (...args: Parameters<typeof actual.renderQuotePdf>) => {
      renderer.calls += 1;
      if (renderer.fail) throw new RangeError("injected renderer failure");
      if (renderer.bytes) return Buffer.alloc(renderer.bytes);
      return actual.renderQuotePdf(...args);
    },
  };
});

const MAX_READ_BYTES = 64 * 1024 * 1024;

const NOW = Date.parse("2026-11-30T10:00:00.000Z");

const setup = (bucket: ObjectStore = new InMemoryObjectStore("b2b-quote-documents")) => {
  const logs: TriggerLogEntry[] = [];
  let now = NOW;
  const store = new QuoteDocumentStore(bucket, { now: () => now });
  const trigger = createQuoteDocumentTrigger(store, {
    logger: (entry) => logs.push(entry),
    now: () => now,
  });
  let messages = 0;
  const deliver = (
    envelope: QuoteDocumentRequestedEnvelope,
    options: { messageId?: string; publishTime?: Date } = {}
  ) =>
    trigger.handle(
      pubSubCloudEvent({
        data: Buffer.from(JSON.stringify(envelope), "utf8"),
        attributes: attributesOf(envelope),
        messageId: options.messageId ?? `m${(messages += 1)}`,
        publishTime: options.publishTime ?? new Date(now),
      })
    );
  return {
    bucket,
    store,
    trigger,
    logs,
    deliver,
    advance: (ms: number) => (now += ms),
  };
};

const readStatus = async (bucket: ObjectStore, quoteId: string, revision: number) => {
  const stored = await readCurrentObject(bucket, statusKey({ quoteId, revision }), MAX_READ_BYTES);
  return stored ? (JSON.parse(stored.data.toString("utf8")) as DocumentStatus) : undefined;
};

const pdfOf = async (bucket: ObjectStore, quoteId: string, revision: number) => {
  const stored = await readCurrentObject(bucket, documentKey({ quoteId, revision }), MAX_READ_BYTES);
  if (!stored) throw new Error(`No PDF for ${quoteId} r${revision}`);
  return stored;
};

describe("quote document snapshot and formatting", () => {
  it("hashes the A3 snapshot as the backend producer does", () => {
    // apps/backend/src/workflows/quote/__tests__/quote-snapshot.unit.spec.ts
    // asserts the same digest for the producer.
    expect(snapshotHash(A3_FIXTURE.snapshot)).toBe(A3_SNAPSHOT_HASH);
    const reordered = Object.fromEntries(Object.entries(A3_FIXTURE.snapshot).reverse());
    expect(snapshotHash(reordered)).toBe(A3_SNAPSHOT_HASH);
  });

  it("reads the revision of a quote event ID only", () => {
    expect(revisionOfEventId("quote-quo_01ABC-sent-r12")).toEqual({
      quoteId: "quo_01ABC",
      revision: 12,
    });
    for (const id of [
      "quote-quo_01ABC-sent-r0",
      "quote-quo_01ABC-sent-r01",
      "quote-quo/x-sent-r1",
      "order-order_1-placed",
      "quote-quo_1-sent-r99999999999999999",
    ]) {
      expect(revisionOfEventId(id)).toBeUndefined();
    }
  });

  it("rounds exact decimals half away from zero to the currency digits", () => {
    expect(formatAmount("48", "eur")).toBe("48.00");
    expect(formatAmount("14.9925", "eur")).toBe("14.99");
    expect(formatAmount("74.9625", "EUR")).toBe("74.96");
    expect(formatAmount("1.005", "eur")).toBe("1.01");
    expect(formatAmount("-1.005", "eur")).toBe("-1.01");
    expect(formatAmount("-0.001", "eur")).toBe("0.00");
    expect(formatAmount("1234567.5", "jpy")).toBe("1,234,568");
    expect(formatAmount("123456789012345678901234567.125", "usd")).toBe(
      "123,456,789,012,345,678,901,234,567.13"
    );
    expect(formatQuantity("1000")).toBe("1,000");
    expect(formatQuantity("1.5")).toBe("1.5");
  });
});

describe("quote PDF", () => {
  const render = (request: QuoteDocumentRequestedEnvelope) =>
    renderQuotePdf({
      quoteId: request.quote_id,
      revision: request.revision,
      sentAt: request.occurred_at,
      snapshot: request.snapshot as DocumentSnapshot,
    });

  it("shows the reference, currency, quantity and total of the A3 fixture", async () => {
    const pdf = await render(A3_FIXTURE);
    const text = await readPdfText(pdf);
    expect(text.pages).toBe(1);
    expect(text.rows).toEqual(
      expect.arrayContaining([
        "Quote #1",
        "Revision 1",
        "Reference quo_e4fixture01",
        "Currency EUR",
        "1080p HD Pro Webcam 2 24.00 0.00 48.00",
        "Tax 0.00",
        "Total EUR 48.00",
      ])
    );
    expect(text.info).toEqual(
      expect.objectContaining({
        Title: "Quote #1 revision 1",
        Subject: "Quote quo_e4fixture01 revision 1",
        CreationDate: "D:20261130090200Z",
      })
    );
    // The same request gives the same bytes.
    expect((await render(A3_FIXTURE)).equals(pdf)).toBe(true);
  });

  it("shows fractional prices, nonzero tax and shipping from the snapshot amounts", async () => {
    const text = await readPdfText(await render(quoteRequest("quo_fraction", 1, fractionalSnapshot())));
    expect(text.rows).toEqual(
      expect.arrayContaining([
        "Quote #7",
        "Currency EUR",
        "Desk lamp 3 19.99 14.99 74.96",
        "Brass · SKU LAMP-BRASS",
        "Shipping: Standard shipping 10.00 2.50 12.50",
        "Items subtotal 59.97",
        "Shipping 10.00",
        "Tax 17.49",
        "Total EUR 87.46",
      ])
    );
  });

  it("continues a long quote on numbered pages and keeps non-Latin titles", async () => {
    const snapshot = fractionalSnapshot();
    snapshot.lines = Array.from({ length: 60 }, (_, index) => ({
      ...snapshot.lines[0]!,
      line_id: `ordli_${String(index).padStart(3, "0")}`,
      title: index === 0 ? "Çelik masa lambası" : `Lamp ${index}`,
    }));
    const text = await readPdfText(await render(quoteRequest("quo_long", 3, snapshot)));
    expect(text.pages).toBeGreaterThan(1);
    expect(text.rows).toContain("Çelik masa lambası 3 19.99 14.99 74.96");
    expect(text.rows).toContain("Lamp 59 3 19.99 14.99 74.96");
    expect(text.rows).toContain(`Quote #7 · Revision 3 · Page ${text.pages} of ${text.pages}`);
    // The closing note is on the last page, above its two-line wrap and the footer.
    expect(text.rows.at(-3)).toMatch(/^The amounts are in EUR/);
  });
});

describe("status replacement rules", () => {
  const base = {
    version: 1 as const,
    event_id: "quote-quo_1-sent-r1",
    quote_id: "quo_1",
    revision: 1,
    object: "quotes/quo_1/r1.pdf",
    updated_at: "2026-11-30T10:00:00.000Z",
  };
  const ready: DocumentStatus = {
    ...base,
    state: "ready",
    generation: "1",
    snapshot_hash: "h",
    pdf_sha256: "p",
    bytes: 1,
  };
  const failed = (code: string): DocumentStatus => ({
    ...base,
    state: "failed",
    code,
    reason: `${code}: detail`,
  });

  it("keeps ready and content failures, and lets anything replace EXPIRED", () => {
    expect(replaces(ready, ready)).toBe(false);
    expect(replaces(ready, { ...ready, generation: "2" })).toBe(true);
    expect(replaces({ ...ready, generation: "10" }, { ...ready, generation: "9" })).toBe(false);
    expect(replaces(ready, failed("EXPIRED"))).toBe(false);
    expect(replaces(ready, failed("DOCUMENT_MISMATCH"))).toBe(true);
    expect(replaces(failed("DOCUMENT_MISMATCH"), ready)).toBe(false);
    expect(replaces(failed("INVALID_SNAPSHOT"), failed("EXPIRED"))).toBe(false);
    expect(replaces(failed("EXPIRED"), ready)).toBe(true);
    expect(replaces(failed("EXPIRED"), failed("DOCUMENT_MISMATCH"))).toBe(true);
  });
});

describe("quote document trigger", () => {
  it("creates one private PDF and a ready status for the A3 request", async () => {
    const { bucket, deliver } = setup();
    expect(await deliver(A3_FIXTURE)).toEqual(
      expect.objectContaining({ outcome: "processed", eventId: A3_FIXTURE.event_id })
    );
    const { object, data } = await pdfOf(bucket, "quo_e4fixture01", 1);
    expect(object).toEqual(
      expect.objectContaining({
        key: "quotes/quo_e4fixture01/r1.pdf",
        contentType: "application/pdf",
        metadata: expect.objectContaining({
          event_id: A3_FIXTURE.event_id,
          quote_id: "quo_e4fixture01",
          revision: "1",
          snapshot_hash: A3_SNAPSHOT_HASH,
        }),
      })
    );
    expect((await readPdfText(data)).rows).toContain("Total EUR 48.00");
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual({
      version: 1,
      state: "ready",
      event_id: A3_FIXTURE.event_id,
      quote_id: "quo_e4fixture01",
      revision: 1,
      object: "quotes/quo_e4fixture01/r1.pdf",
      generation: object.generation,
      snapshot_hash: A3_SNAPSHOT_HASH,
      pdf_sha256: object.metadata.pdf_sha256,
      bytes: data.length,
      updated_at: "2026-11-30T10:00:00.000Z",
    });
  });

  it("keeps one object and its status for a duplicate delivery and a replay", async () => {
    const { bucket, deliver, advance } = setup();
    await deliver(A3_FIXTURE, { messageId: "first" });
    const before = await pdfOf(bucket, "quo_e4fixture01", 1);
    const status = await readStatus(bucket, "quo_e4fixture01", 1);
    advance(60_000);
    // A redelivery of the same message, then a republish with a new ID.
    expect((await deliver(A3_FIXTURE, { messageId: "first" })).outcome).toBe("processed");
    expect((await deliver(A3_FIXTURE, { messageId: "replay" })).outcome).toBe("processed");
    expect((await pdfOf(bucket, "quo_e4fixture01", 1)).object.generation).toBe(before.object.generation);
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(status);
    expect((bucket as InMemoryObjectStore).keys()).toEqual([
      "quotes/quo_e4fixture01/r1.pdf",
      "quotes/quo_e4fixture01/r1.status.json",
    ]);
  });

  it("keeps a ready revision ready on replay without rendering it again", async () => {
    const { bucket, deliver } = setup();
    renderer.fail = false;
    await deliver(A3_FIXTURE, { messageId: "first" });
    const status = await readStatus(bucket, "quo_e4fixture01", 1);
    const calls = renderer.calls;
    renderer.fail = true;
    try {
      expect((await deliver(A3_FIXTURE, { messageId: "replay" })).outcome).toBe("processed");
    } finally {
      renderer.fail = false;
    }
    expect(renderer.calls).toBe(calls);
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(status);
  });

  it("records the new generation when a ready PDF was removed and the revision is replayed", async () => {
    const { bucket, deliver } = setup();
    await deliver(A3_FIXTURE, { messageId: "first" });
    const removed = await pdfOf(bucket, "quo_e4fixture01", 1);
    (bucket as InMemoryObjectStore).delete(removed.object.key);
    expect((await deliver(A3_FIXTURE, { messageId: "replay" })).outcome).toBe("processed");
    const recreated = await pdfOf(bucket, "quo_e4fixture01", 1);
    expect(recreated.object.generation).not.toBe(removed.object.generation);
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(
      expect.objectContaining({ state: "ready", generation: recreated.object.generation })
    );
  });

  it("records RENDER_FAILED when no PDF exists and the renderer throws", async () => {
    const { bucket, deliver } = setup();
    renderer.fail = true;
    try {
      expect(await deliver(A3_FIXTURE)).toEqual(
        expect.objectContaining({
          outcome: "rejected",
          reason: "RENDER_FAILED: the PDF renderer threw RangeError",
        })
      );
    } finally {
      renderer.fail = false;
    }
    expect(await bucket.getObject("quotes/quo_e4fixture01/r1.pdf")).toBeUndefined();
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "RENDER_FAILED" })
    );
  });

  it("records RENDER_FAILED and writes no PDF when the rendered PDF is too large", async () => {
    const { bucket, deliver } = setup();
    renderer.bytes = MAX_PDF_BYTES + 1;
    try {
      expect(await deliver(A3_FIXTURE)).toEqual(
        expect.objectContaining({
          outcome: "rejected",
          reason: `RENDER_FAILED: the PDF is larger than ${MAX_PDF_BYTES} bytes`,
        })
      );
    } finally {
      renderer.bytes = 0;
    }
    expect(await bucket.getObject("quotes/quo_e4fixture01/r1.pdf")).toBeUndefined();
  });

  it("does not render a revision again after a terminal render failure", async () => {
    const { bucket, deliver } = setup();
    renderer.fail = true;
    try {
      await deliver(A3_FIXTURE, { messageId: "failed" });
    } finally {
      renderer.fail = false;
    }
    const status = await readStatus(bucket, "quo_e4fixture01", 1);
    const calls = renderer.calls;
    expect(await deliver(A3_FIXTURE, { messageId: "replay" })).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "RENDER_FAILED" })
    );
    expect(renderer.calls).toBe(calls);
    expect(await bucket.getObject("quotes/quo_e4fixture01/r1.pdf")).toBeUndefined();
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(status);
  });

  it("rejects an invalid snapshot whose stored PDF has another snapshot hash", async () => {
    const { bucket, deliver } = setup();
    await deliver(A3_FIXTURE, { messageId: "first" });
    const snapshot = structuredClone(A3_FIXTURE.snapshot) as Record<string, any>;
    snapshot.lines[0].quantity = "two";
    expect(
      await deliver({ ...A3_FIXTURE, snapshot }, { messageId: "contradicting" })
    ).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "INVALID_SNAPSHOT",
        reason: "INVALID_SNAPSHOT: missing or invalid snapshot fields: lines[0].quantity",
      })
    );
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "INVALID_SNAPSHOT" })
    );
  });

  it("creates one object when two deliveries of one revision run at once", async () => {
    const { bucket, deliver } = setup();
    const outcomes = await Promise.all([
      deliver(A3_FIXTURE, { messageId: "a" }),
      deliver(A3_FIXTURE, { messageId: "b" }),
    ]);
    expect(outcomes.map((outcome) => outcome.outcome)).toEqual(["processed", "processed"]);
    const status = await readStatus(bucket, "quo_e4fixture01", 1);
    expect(status).toEqual(
      expect.objectContaining({
        state: "ready",
        generation: (await pdfOf(bucket, "quo_e4fixture01", 1)).object.generation,
      })
    );
  });

  it("leaves a newer revision intact when an older revision is replayed", async () => {
    const { bucket, deliver } = setup();
    const older = quoteRequest("quo_rev", 1);
    const newer = quoteRequest("quo_rev", 2, fractionalSnapshot());
    await deliver(older);
    await deliver(newer);
    const newerPdf = await pdfOf(bucket, "quo_rev", 2);
    const newerStatus = await readStatus(bucket, "quo_rev", 2);
    expect((await deliver(older, { messageId: "older-replay" })).outcome).toBe("processed");
    expect(await pdfOf(bucket, "quo_rev", 2)).toEqual(newerPdf);
    expect(await readStatus(bucket, "quo_rev", 2)).toEqual(newerStatus);
    expect((await readPdfText(newerPdf.data)).rows).toContain("Total EUR 87.46");
    expect((await readPdfText((await pdfOf(bucket, "quo_rev", 1)).data)).rows).toContain(
      "Total EUR 48.00"
    );
  });

  it("marks a revision failed when its stored PDF was corrupted, and keeps the object", async () => {
    const { bucket, deliver } = setup();
    await deliver(A3_FIXTURE);
    const stored = await pdfOf(bucket, "quo_e4fixture01", 1);
    (bucket as InMemoryObjectStore).put(
      stored.object.key,
      Buffer.from("%PDF-1.3 corrupted"),
      { contentType: "application/pdf", metadata: stored.object.metadata }
    );
    expect(await deliver(A3_FIXTURE, { messageId: "after-corruption" })).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "DOCUMENT_MISMATCH",
        reason: "DOCUMENT_MISMATCH: the stored document bytes do not match their digest",
      })
    );
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(
      expect.objectContaining({
        state: "failed",
        code: "DOCUMENT_MISMATCH",
        object: "quotes/quo_e4fixture01/r1.pdf",
      })
    );
    expect((await pdfOf(bucket, "quo_e4fixture01", 1)).data.toString()).toBe("%PDF-1.3 corrupted");
    // The failure is terminal: a later delivery does not make it ready.
    expect((await deliver(A3_FIXTURE, { messageId: "later" })).outcome).toBe("rejected");
    expect((await readStatus(bucket, "quo_e4fixture01", 1))?.state).toBe("failed");
    const rejection = await readCurrentObject(bucket, "rejections/quote-document/after-corruption.json", MAX_READ_BYTES);
    expect(JSON.parse(rejection!.data.toString())).toEqual(
      expect.objectContaining({ event_id: A3_FIXTURE.event_id, code: "DOCUMENT_MISMATCH" })
    );
  });

  it("marks a revision failed when its stored PDF is larger than the read bound", async () => {
    const { bucket, deliver } = setup();
    (bucket as InMemoryObjectStore).put(
      "quotes/quo_e4fixture01/r1.pdf",
      Buffer.alloc(MAX_PDF_BYTES + 1),
      { contentType: "application/pdf" }
    );
    expect(await deliver(A3_FIXTURE)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        reason: `DOCUMENT_MISMATCH: the stored document is larger than ${MAX_PDF_BYTES} bytes`,
      })
    );
  });

  it("replaces an oversized status object that it cannot read", async () => {
    const { bucket, deliver } = setup();
    (bucket as InMemoryObjectStore).put(
      statusKey({ quoteId: "quo_e4fixture01", revision: 1 }),
      Buffer.alloc(MAX_STATUS_BYTES + 1, 0x20),
      { contentType: "application/json" }
    );
    expect((await deliver(A3_FIXTURE)).outcome).toBe("processed");
    expect((await readStatus(bucket, "quo_e4fixture01", 1))?.state).toBe("ready");
  });

  it("marks a revision failed when an existing object has another snapshot hash", async () => {
    const { bucket, deliver } = setup();
    const request = quoteRequest("quo_other", 1);
    (bucket as InMemoryObjectStore).put(
      "quotes/quo_other/r1.pdf",
      Buffer.from("%PDF-1.3 other"),
      {
        contentType: "application/pdf",
        metadata: {
          event_id: request.event_id,
          quote_id: "quo_other",
          revision: "1",
          snapshot_hash: "0".repeat(64),
          pdf_sha256: "unused",
        },
      }
    );
    expect(await deliver(request)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        reason: "DOCUMENT_MISMATCH: the stored document has another snapshot hash",
      })
    );
    expect(await readStatus(bucket, "quo_other", 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "DOCUMENT_MISMATCH" })
    );
  });

  it("rejects an invalid snapshot as terminal, records why, and continues with valid work", async () => {
    const { bucket, deliver, logs } = setup();
    const snapshot = structuredClone(A3_FIXTURE.snapshot) as Record<string, any>;
    snapshot.lines[0].quantity = "two";
    snapshot.totals.total = 48;
    snapshot.lines[0].title = "buyer@example.com";
    const invalid = quoteRequest("quo_invalid", 1, snapshot);
    expect(await deliver(invalid, { messageId: "bad" })).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "INVALID_SNAPSHOT",
        reason: "INVALID_SNAPSHOT: missing or invalid snapshot fields: lines[0].quantity, totals.total",
      })
    );
    expect(await readStatus(bucket, "quo_invalid", 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "INVALID_SNAPSHOT" })
    );
    expect(await bucket.getObject("quotes/quo_invalid/r1.pdf")).toBeUndefined();
    expect(JSON.stringify(logs)).not.toContain("buyer@example.com");
    expect((await deliver(quoteRequest("quo_valid", 1))).outcome).toBe("processed");
  });

  it("asks for a retry, and writes no status, when the storage fails", async () => {
    const inner = new InMemoryObjectStore("b2b-quote-documents");
    inner.fail("createObject", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    const { deliver, logs } = setup(inner);
    await expect(deliver(A3_FIXTURE, { messageId: "flaky" })).rejects.toThrow(
      "ECONNRESET: socket hang up"
    );
    expect(logs.at(-1)).toEqual(expect.objectContaining({ outcome: "retry", terminal: false }));
    expect(inner.keys()).toEqual([]);
    expect((await deliver(A3_FIXTURE, { messageId: "flaky" })).outcome).toBe("processed");
    expect((await readStatus(inner, "quo_e4fixture01", 1))?.state).toBe("ready");
  });

  it("records EXPIRED for a request that no delivery finished, and a replay then makes it ready", async () => {
    const { bucket, deliver, advance } = setup();
    const publishTime = new Date(NOW);
    advance(24 * 60 * 60 * 1000);
    expect(await deliver(A3_FIXTURE, { messageId: "old", publishTime })).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "EXPIRED" })
    );
    expect(await readStatus(bucket, "quo_e4fixture01", 1)).toEqual(
      expect.objectContaining({
        state: "failed",
        code: "EXPIRED",
        reason: expect.stringMatching(/^EXPIRED: the message is \d+ ms old\./),
      })
    );
    // An operator replay publishes the same event again.
    expect((await deliver(A3_FIXTURE, { messageId: "replay" })).outcome).toBe("processed");
    expect((await readStatus(bucket, "quo_e4fixture01", 1))?.state).toBe("ready");
    // A late redelivery of the old message does not change a ready status.
    expect((await deliver(A3_FIXTURE, { messageId: "old", publishTime })).outcome).toBe(
      "rejected"
    );
    expect((await readStatus(bucket, "quo_e4fixture01", 1))?.state).toBe("ready");
  });
});

describe("the status cases shared with the API (Q3)", () => {
  const cases = JSON.parse(
    readFileSync(
      new URL("../../fixtures/quote-documents/v1/status-cases.json", import.meta.url),
      "utf8"
    )
  ) as {
    revision: { quote_id: string; revision: number; event_id: string; snapshot_hash: string };
    keys: { document: string; status: string };
    statuses: { ready: DocumentStatus; failed: DocumentStatus };
  };
  const revision = { quoteId: cases.revision.quote_id, revision: cases.revision.revision };

  it("names the keys that the API reads", () => {
    expect(A3_FIXTURE.event_id).toBe(cases.revision.event_id);
    expect(A3_SNAPSHOT_HASH).toBe(cases.revision.snapshot_hash);
    expect(documentKey(revision)).toBe(cases.keys.document);
    expect(statusKey(revision)).toBe(cases.keys.status);
  });

  it("writes a ready status with the fields of the shared case", async () => {
    const { bucket, deliver } = setup();
    await deliver(A3_FIXTURE);
    const { object, data } = await pdfOf(bucket, revision.quoteId, revision.revision);
    expect(await readStatus(bucket, revision.quoteId, revision.revision)).toEqual({
      ...cases.statuses.ready,
      generation: object.generation,
      pdf_sha256: object.metadata.pdf_sha256,
      bytes: data.length,
    });
  });

  it("writes a failed status equal to the shared case", async () => {
    const { bucket, deliver } = setup();
    renderer.fail = true;
    try {
      await deliver(A3_FIXTURE);
    } finally {
      renderer.fail = false;
    }
    expect(await readStatus(bucket, revision.quoteId, revision.revision)).toEqual(
      cases.statuses.failed
    );
  });
});
