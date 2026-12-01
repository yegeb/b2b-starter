import { createHash } from "node:crypto";
import {
  CloudStorageBucket,
  ObjectNotFoundError,
  ObjectTooLargeError,
  type StoredObject,
} from "../../utils/cloud-storage";

/**
 * Reads of the private quote documents (CMPE 48A task Q3).
 *
 * The PDF function (Q2, `apps/functions/src/quote-document/documents.ts`)
 * writes two objects for each sent revision:
 *
 * | Object                                      | Content                                          |
 * | ------------------------------------------- | ------------------------------------------------ |
 * | `quotes/<quote_id>/r<revision>.pdf`         | The PDF, created once.                           |
 * | `quotes/<quote_id>/r<revision>.status.json` | `ready` or `failed`. No object means pending.    |
 *
 * The API only reads these objects. It selects the keys from the revision
 * that the quote module recorded at the merchant send, never from the
 * request, and it serves the PDF only after these checks:
 *
 * - The status names the event ID, the quote and the revision of the
 *   recorded revision. A status of another request counts as no status.
 * - The read names the PDF generation of the `ready` status, so a later
 *   write never changes the bytes that the status describes.
 * - The PDF metadata names the same request and snapshot hash, and the
 *   SHA-256 of the bytes equals the digest of the status and of the
 *   metadata.
 *
 * The fixture `apps/functions/fixtures/quote-documents/v1/status-cases.json`
 * holds the keys and the statuses that both packages test.
 */

export const QUOTE_DOCUMENT_PDF_CONTENT_TYPE = "application/pdf";
/** The status object version that the PDF function writes. */
export const QUOTE_DOCUMENT_STATUS_VERSION = 1;
/** The largest PDF that the PDF function writes, and that the API reads. */
export const QUOTE_DOCUMENT_MAX_PDF_BYTES = 8 * 1024 * 1024;
/** The largest status object that the PDF function and the API read. */
export const QUOTE_DOCUMENT_MAX_STATUS_BYTES = 64 * 1024;
/** Reads of the live status generation, at most, while it changes. */
export const QUOTE_DOCUMENT_STATUS_READ_ATTEMPTS = 3;

/** The failure code of a revision that the worker could not publish. */
export const PUBLICATION_FAILED_CODE = "PUBLICATION_FAILED";

/** The recorded revision of a quote that selects its document. */
export type QuoteDocumentRevision = {
  quote_id: string;
  revision: number;
  event_id: string;
  snapshot_hash: string;
};

export const quoteDocumentKey = ({
  quote_id,
  revision,
}: Pick<QuoteDocumentRevision, "quote_id" | "revision">) =>
  `quotes/${quote_id}/r${revision}.pdf`;

export const quoteDocumentStatusKey = ({
  quote_id,
  revision,
}: Pick<QuoteDocumentRevision, "quote_id" | "revision">) =>
  `quotes/${quote_id}/r${revision}.status.json`;

type StatusBase = {
  version: typeof QUOTE_DOCUMENT_STATUS_VERSION;
  event_id: string;
  quote_id: string;
  revision: number;
  object: string;
  updated_at: string;
};

export type ReadyQuoteDocumentStatus = StatusBase & {
  state: "ready";
  generation: string;
  snapshot_hash: string;
  pdf_sha256: string;
  bytes: number;
};

export type FailedQuoteDocumentStatus = StatusBase & {
  state: "failed";
  code: string;
  reason: string;
};

export type QuoteDocumentStatus =
  | ReadyQuoteDocumentStatus
  | FailedQuoteDocumentStatus;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const GENERATION = /^[1-9][0-9]{0,19}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * The status in `data` when it is a status of `revision`, or undefined. A
 * status of another request, an unknown version or a malformed field counts
 * as no status, as the PDF function counts it.
 */
export const parseQuoteDocumentStatus = (
  data: Buffer,
  revision: QuoteDocumentRevision
): QuoteDocumentStatus | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    value.version !== QUOTE_DOCUMENT_STATUS_VERSION ||
    value.event_id !== revision.event_id ||
    value.quote_id !== revision.quote_id ||
    value.revision !== revision.revision ||
    value.object !== quoteDocumentKey(revision) ||
    typeof value.updated_at !== "string" ||
    Number.isNaN(Date.parse(value.updated_at))
  ) {
    return undefined;
  }
  if (value.state === "ready") {
    return typeof value.generation === "string" &&
      GENERATION.test(value.generation) &&
      value.snapshot_hash === revision.snapshot_hash &&
      typeof value.pdf_sha256 === "string" &&
      SHA256.test(value.pdf_sha256) &&
      Number.isSafeInteger(value.bytes) &&
      (value.bytes as number) > 0 &&
      (value.bytes as number) <= QUOTE_DOCUMENT_MAX_PDF_BYTES
      ? (value as ReadyQuoteDocumentStatus)
      : undefined;
  }
  if (value.state === "failed") {
    return typeof value.code === "string" &&
      CODE.test(value.code) &&
      typeof value.reason === "string"
      ? (value as FailedQuoteDocumentStatus)
      : undefined;
  }
  return undefined;
};

/** The document state that the API returns. */
export type QuoteDocumentState =
  | { state: "pending" }
  | {
      state: "ready";
      bytes: number;
      sha256: string;
      updated_at: string;
    }
  | {
      state: "failed";
      code: string;
      reason: string;
      updated_at: string | null;
    };

/** The PDF of a ready revision cannot be served. The detail stays private. */
export class QuoteDocumentUnavailableError extends Error {
  constructor(readonly detail: string) {
    super(`the quote document is unavailable: ${detail}`);
    this.name = "QuoteDocumentUnavailableError";
  }
}

const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

/** Reads of the documents in one private bucket. */
export class QuoteDocumentReader {
  constructor(readonly bucket: CloudStorageBucket) {}

  /**
   * The status object of `revision`, or undefined when none exists or when
   * it is not a status of `revision`. The content belongs to the live
   * generation: when a write replaces the status between the metadata read
   * and the content read, the reader reads the new generation.
   */
  async readStatus(
    revision: QuoteDocumentRevision
  ): Promise<QuoteDocumentStatus | undefined> {
    const key = quoteDocumentStatusKey(revision);
    for (
      let attempt = 0;
      attempt < QUOTE_DOCUMENT_STATUS_READ_ATTEMPTS;
      attempt += 1
    ) {
      const object = await this.bucket.getObject(key);
      if (!object) {
        return undefined;
      }
      if (object.size > QUOTE_DOCUMENT_MAX_STATUS_BYTES) {
        return undefined;
      }
      try {
        return parseQuoteDocumentStatus(
          await this.bucket.readObject(
            key,
            object.generation,
            QUOTE_DOCUMENT_MAX_STATUS_BYTES
          ),
          revision
        );
      } catch (error) {
        if (error instanceof ObjectTooLargeError) {
          return undefined;
        }
        if (!(error instanceof ObjectNotFoundError)) {
          throw error;
        }
      }
    }
    // The status changed during each read: the function is writing it.
    return undefined;
  }

  /**
   * The state of the document of `revision`. `outboxStatus` is the
   * publication state of the revision row: a request that the worker could
   * not publish never reaches the function, so the revision is failed until
   * an operator replays it.
   */
  async state(
    revision: QuoteDocumentRevision,
    outboxStatus: string
  ): Promise<{
    state: QuoteDocumentState;
    status: QuoteDocumentStatus | undefined;
  }> {
    const status = await this.readStatus(revision);
    if (status?.state === "ready") {
      return {
        status,
        state: {
          state: "ready",
          bytes: status.bytes,
          sha256: status.pdf_sha256,
          updated_at: status.updated_at,
        },
      };
    }
    if (status?.state === "failed") {
      return {
        status,
        state: {
          state: "failed",
          code: status.code,
          reason: status.reason,
          updated_at: status.updated_at,
        },
      };
    }
    if (outboxStatus === "failed") {
      return {
        status,
        state: {
          state: "failed",
          code: PUBLICATION_FAILED_CODE,
          reason: `${PUBLICATION_FAILED_CODE}: the document request was not delivered`,
          updated_at: null,
        },
      };
    }
    return { status, state: { state: "pending" } };
  }

  /**
   * The PDF bytes that the `ready` status of `revision` names. Throws
   * `QuoteDocumentUnavailableError` when the object no longer matches the
   * status, for example after an operator removed or replaced it.
   */
  async readPdf(
    revision: QuoteDocumentRevision,
    status: ReadyQuoteDocumentStatus
  ): Promise<{ object: StoredObject; data: Buffer }> {
    const key = quoteDocumentKey(revision);
    const object = await this.bucket.getObject(key);
    if (!object || object.generation !== status.generation) {
      throw new QuoteDocumentUnavailableError(
        "the ready status names another generation"
      );
    }
    const metadata = object.metadata;
    if (
      object.contentType !== QUOTE_DOCUMENT_PDF_CONTENT_TYPE ||
      metadata.event_id !== revision.event_id ||
      metadata.quote_id !== revision.quote_id ||
      metadata.revision !== String(revision.revision) ||
      metadata.snapshot_hash !== revision.snapshot_hash ||
      metadata.pdf_sha256 !== status.pdf_sha256
    ) {
      throw new QuoteDocumentUnavailableError(
        "the object metadata does not match the revision"
      );
    }
    let data: Buffer;
    try {
      data = await this.bucket.readObject(
        key,
        status.generation,
        QUOTE_DOCUMENT_MAX_PDF_BYTES
      );
    } catch (error) {
      if (
        error instanceof ObjectNotFoundError ||
        error instanceof ObjectTooLargeError
      ) {
        throw new QuoteDocumentUnavailableError(error.message);
      }
      throw error;
    }
    if (data.length !== status.bytes || sha256(data) !== status.pdf_sha256) {
      throw new QuoteDocumentUnavailableError(
        "the bytes do not match the ready status"
      );
    }
    return { object, data };
  }
}
