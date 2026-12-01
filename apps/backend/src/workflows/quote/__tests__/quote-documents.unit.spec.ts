import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  parseQuoteDocumentStatus,
  quoteDocumentKey,
  quoteDocumentStatusKey,
  QUOTE_DOCUMENT_MAX_PDF_BYTES,
  type QuoteDocumentRevision,
} from "../../../modules/quote/documents";

/**
 * The keys and status objects that the PDF function (Q2) writes and that the
 * document routes (Q3) read. The functions package tests the same file.
 */
const cases = JSON.parse(
  readFileSync(
    join(__dirname, "..", "..", "..", "..", "..", "functions", "fixtures", "quote-documents", "v1", "status-cases.json"),
    "utf8"
  )
) as {
  revision: QuoteDocumentRevision;
  keys: { document: string; status: string };
  statuses: { ready: Record<string, unknown>; failed: Record<string, unknown> };
};

const json = (value: unknown) => Buffer.from(JSON.stringify(value));

describe("the quote document cases shared with the PDF function", () => {
  it("selects the keys of the recorded revision", () => {
    expect(quoteDocumentKey(cases.revision)).toBe(cases.keys.document);
    expect(quoteDocumentStatusKey(cases.revision)).toBe(cases.keys.status);
  });

  it.each(["ready", "failed"] as const)("reads the %s status", (state) => {
    expect(
      parseQuoteDocumentStatus(json(cases.statuses[state]), cases.revision)
    ).toEqual(cases.statuses[state]);
  });
});

describe("parseQuoteDocumentStatus", () => {
  const ready = cases.statuses.ready;
  const failed = cases.statuses.failed;

  it.each([
    ["another event ID", { ...ready, event_id: "quote-quo_e4fixture01-sent-r2" }],
    ["another quote", { ...ready, quote_id: "quo_other" }],
    ["another revision", { ...ready, revision: 2 }],
    ["another object", { ...ready, object: "quotes/quo_other/r1.pdf" }],
    ["another snapshot hash", { ...ready, snapshot_hash: "f".repeat(64) }],
    ["another version", { ...ready, version: 2 }],
    ["an unknown state", { ...ready, state: "processing" }],
    ["a generation that is not a number", { ...ready, generation: "1; drop" }],
    ["a digest that is not SHA-256", { ...ready, pdf_sha256: "abc" }],
    ["a size above the PDF bound", { ...ready, bytes: QUOTE_DOCUMENT_MAX_PDF_BYTES + 1 }],
    ["an empty PDF", { ...ready, bytes: 0 }],
    ["an invalid time", { ...ready, updated_at: "yesterday" }],
    ["a failure without a code", { ...failed, code: undefined }],
    ["a failure with a lowercase code", { ...failed, code: "render_failed" }],
    ["a failure without a reason", { ...failed, reason: 42 }],
    ["an array", [ready]],
  ])("counts a status with %s as no status", (_, value) => {
    expect(parseQuoteDocumentStatus(json(value), cases.revision)).toBeUndefined();
  });

  it("counts malformed JSON as no status", () => {
    expect(
      parseQuoteDocumentStatus(Buffer.from("{\"version\":1,"), cases.revision)
    ).toBeUndefined();
  });
});
