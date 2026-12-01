/**
 * The state of the PDF of a quote (CMPE 48A task Q4).
 *
 * The status route of the API answers for the last revision that the
 * merchant sent: 202 with `pending`, 200 with `ready` and the size of the
 * PDF, or 200 with `failed`, a code and a redacted reason. A quote without
 * a sent revision gets 404. This module turns each answer into one view, so
 * the page never shows a storage detail or crashes on an error answer.
 *
 * The storefront quote page has the same module in
 * `apps/storefront/src/modules/quotes/components/quote-document/`. Keep
 * the two copies equal.
 */

export type QuoteDocumentView =
  | { kind: "loading" }
  | { kind: "pending"; revision: number }
  /** Still pending after the last poll of the bound. */
  | { kind: "stalled"; revision: number }
  | { kind: "ready"; revision: number; bytes: number; updatedAt: string }
  | { kind: "failed"; revision: number; reason: string }
  /** No revision was sent, so no PDF exists. */
  | { kind: "not_sent" }
  | { kind: "signed_out" }
  | { kind: "unavailable" };

export type QuoteDocumentStatusResult = Exclude<
  QuoteDocumentView,
  { kind: "loading" } | { kind: "stalled" }
>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const isRevision = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1;

/** The view of one answer of the status route. */
export const interpretDocumentStatus = (
  status: number,
  body: unknown
): QuoteDocumentStatusResult => {
  if (status === 401 || status === 403) {
    return { kind: "signed_out" };
  }
  if (status === 404) {
    return { kind: "not_sent" };
  }
  if (status !== 200 && status !== 202) {
    return { kind: "unavailable" };
  }

  const document = isRecord(body) ? body.quote_document : undefined;
  if (!isRecord(document) || !isRevision(document.revision)) {
    return { kind: "unavailable" };
  }
  const { revision } = document;

  if (document.state === "pending") {
    return { kind: "pending", revision };
  }
  if (
    document.state === "ready" &&
    typeof document.bytes === "number" &&
    typeof document.updated_at === "string"
  ) {
    return {
      kind: "ready",
      revision,
      bytes: document.bytes,
      updatedAt: document.updated_at,
    };
  }
  if (document.state === "failed" && typeof document.reason === "string") {
    return { kind: "failed", revision, reason: document.reason };
  }
  return { kind: "unavailable" };
};

/**
 * The poll bound of a pending PDF. The page reads the state at most
 * `checks` times, with a delay that grows from `firstDelayMs` by `factor`
 * up to `maxDelayMs`. The bound is about one minute. A failed read during
 * the poll counts as one check. After the last check the page shows that
 * the PDF is still generating and stops polling.
 */
export const DOCUMENT_POLL = {
  checks: 8,
  firstDelayMs: 2_000,
  factor: 1.5,
  maxDelayMs: 15_000,
  /** A read that takes longer counts as a failed read. */
  requestTimeoutMs: 10_000,
} as const;

/** The delay before check `check + 1`, for `check` from 1. */
export const pollDelayMs = (check: number) =>
  Math.min(
    Math.round(
      DOCUMENT_POLL.firstDelayMs * DOCUMENT_POLL.factor ** (check - 1)
    ),
    DOCUMENT_POLL.maxDelayMs
  );

/** For example `"812 B"`, `"48.2 KB"` or `"1.3 MB"`. */
export const formatBytes = (bytes: number) => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

/** The file name of a downloaded PDF, for example `quote-12-r2.pdf`. */
export const documentFileName = (
  quoteNumber: string | number,
  revision: number
) => `quote-${quoteNumber}-r${revision}.pdf`;

export type DownloadOutcome =
  /** `revision` is the revision of the saved PDF. */
  | { ok: true; revision: number }
  /** `recheck` is true when the state of the PDF changed on the server. */
  | { ok: false; message: string; recheck: boolean };

const UNAVAILABLE = "The PDF is temporarily unavailable. Try again later.";

/** The outcome of a file route answer that is not a PDF. */
export const interpretDownloadFailure = (status: number): DownloadOutcome => {
  if (status === 409) {
    return {
      ok: false,
      message: "The PDF is not ready. Its state was checked again.",
      recheck: true,
    };
  }
  if (status === 401 || status === 403) {
    return {
      ok: false,
      message: "Your session has ended. Sign in again to download the PDF.",
      recheck: false,
    };
  }
  if (status === 404) {
    return {
      ok: false,
      message: "The PDF was not found.",
      recheck: true,
    };
  }
  return { ok: false, message: UNAVAILABLE, recheck: false };
};

/**
 * The revision in the file name of a file route answer, for example 2 for
 * `attachment; filename="quote-quo_01-r2.pdf"`.
 */
export const servedRevision = (disposition: string | null) => {
  const match = disposition?.match(/filename="[^"]*-r(\d+)\.pdf"/);
  const revision = match ? Number(match[1]) : undefined;
  return isRevision(revision) ? revision : undefined;
};

/**
 * Reads the PDF through the file route of the API and saves it as
 * `quote-<quoteNumber>-r<revision>.pdf`. The route selects the revision
 * on the server, so the file name uses the revision of the answer. The
 * route checks the caller, so the browser never gets a storage URL.
 */
export const downloadQuoteDocument = async (
  url: string,
  init: RequestInit,
  quoteNumber: string | number
): Promise<DownloadOutcome> => {
  let response: Response;
  try {
    response = await fetch(url, { ...init, cache: "no-store" });
  } catch {
    return { ok: false, message: UNAVAILABLE, recheck: false };
  }
  if (!response.ok) {
    return interpretDownloadFailure(response.status);
  }
  if (!response.headers.get("content-type")?.startsWith("application/pdf")) {
    return { ok: false, message: UNAVAILABLE, recheck: false };
  }
  const revision = servedRevision(response.headers.get("content-disposition"));
  if (revision === undefined) {
    return { ok: false, message: UNAVAILABLE, recheck: false };
  }

  let blob: Blob;
  try {
    blob = await response.blob();
  } catch {
    return { ok: false, message: UNAVAILABLE, recheck: false };
  }
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = documentFileName(quoteNumber, revision);
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke the URL after the browser has started the download.
  setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
  return { ok: true, revision };
};
