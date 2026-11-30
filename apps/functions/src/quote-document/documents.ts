import { createHash, randomUUID } from "node:crypto";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  CloudStorageConfigError,
  createCloudStorageClient,
  ObjectChangedError,
  ObjectExistsError,
  ObjectTooLargeError,
  parseBucketName,
  readCurrentObject,
  type ObjectStore,
  type StoredObject,
} from "../shared/cloud-storage.ts";
import type { RejectionRecord } from "../shared/stores.ts";

/**
 * Private quote documents in Cloud Storage (CMPE 48A task Q2).
 *
 * | Object                                   | Content                                              |
 * | ---------------------------------------- | ---------------------------------------------------- |
 * | `quotes/<quote_id>/r<revision>.pdf`      | The PDF. Created once with `ifGenerationMatch: 0`.   |
 * | `quotes/<quote_id>/r<revision>.status.json` | The state of the revision: `ready` or `failed`.   |
 * | `rejections/quote-document/<message_id>.json` | One record for each terminal outcome.           |
 *
 * The PDF has the custom metadata `event_id`, `quote_id`, `revision`,
 * `snapshot_hash` and `pdf_sha256`. A delivery that finds the PDF of its
 * revision accepts it only when every value matches its request and the
 * bytes match `pdf_sha256`. Each revision has its own keys, so a delivery
 * for one revision never writes the objects of another revision.
 *
 * The status object is the state of the revision that task Q3 reads: no
 * object means pending. Every delivery checks the PDF again, so a replay
 * finds a PDF that changed after it was ready. A delivery that finds a
 * matching PDF does not check or render the snapshot again, so a replay of a
 * ready revision stays ready. The rules of `recordStatus`:
 *
 * - A `ready` stays until a `ready` with a larger PDF generation replaces
 *   it, so the status names the newest PDF object after an operator
 *   removed the PDF and a replay created it again.
 * - A content failure, such as `DOCUMENT_MISMATCH`, replaces `ready` and is
 *   terminal: no later write replaces it. A delivery records a content
 *   failure for a ready revision only when the stored PDF does not match
 *   its request.
 * - `EXPIRED` means that no delivery finished within the age bound, for
 *   example during a storage outage. It never replaces `ready`, and a later
 *   delivery of the same request, such as an operator replay, replaces it.
 *
 * The bucket must deny public access. Only the function writes these
 * objects, and only the API reads them.
 */

export const QUOTE_DOCUMENTS_BUCKET_ENV = "CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET";
export const QUOTE_DOCUMENT_FUNCTION = "quote-document";
export const PDF_CONTENT_TYPE = "application/pdf";
export const STATUS_CONTENT_TYPE = "application/json";
export const STATUS_VERSION = 1;
/**
 * The largest PDF that the function writes or reads. A rendered quote of the
 * largest snapshot that the 128 KiB envelope cap allows stays far below it.
 */
export const MAX_PDF_BYTES = 8 * 1024 * 1024;
/** The largest status object that the function reads. */
export const MAX_STATUS_BYTES = 64 * 1024;
/** Writes of the status object that lose to a concurrent writer, at most. */
export const STATUS_WRITE_ATTEMPTS = 5;

export type DocumentRevision = { quoteId: string; revision: number };

const EVENT_ID = /^quote-([A-Za-z0-9_]{1,200})-sent-r([1-9][0-9]{0,15})$/;

/** The revision of a `quote-<quote_id>-sent-r<revision>` event ID. */
export const revisionOfEventId = (eventId: string): DocumentRevision | undefined => {
  const match = EVENT_ID.exec(eventId);
  const revision = Number(match?.[2]);
  return match && Number.isSafeInteger(revision)
    ? { quoteId: match[1]!, revision }
    : undefined;
};

export const documentKey = ({ quoteId, revision }: DocumentRevision) =>
  `quotes/${quoteId}/r${revision}.pdf`;

export const statusKey = ({ quoteId, revision }: DocumentRevision) =>
  `quotes/${quoteId}/r${revision}.status.json`;

type StatusBase = {
  version: typeof STATUS_VERSION;
  event_id: string;
  quote_id: string;
  revision: number;
  /** The key of the PDF. */
  object: string;
  updated_at: string;
};

export type ReadyStatus = StatusBase & {
  state: "ready";
  /** The generation of the PDF object. */
  generation: string;
  snapshot_hash: string;
  pdf_sha256: string;
  bytes: number;
};

export type FailedStatus = StatusBase & {
  state: "failed";
  code: string;
  /** `<CODE>: <redacted detail>`, with no customer details. */
  reason: string;
};

export type DocumentStatus = ReadyStatus | FailedStatus;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseStatus = (data: Buffer): DocumentStatus | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(data.toString("utf8"));
  } catch {
    return undefined;
  }
  if (
    !isRecord(value) ||
    value.version !== STATUS_VERSION ||
    typeof value.event_id !== "string" ||
    typeof value.updated_at !== "string"
  ) {
    return undefined;
  }
  if (value.state === "ready" && typeof value.snapshot_hash === "string") {
    return value as ReadyStatus;
  }
  if (value.state === "failed" && typeof value.code === "string") {
    return value as FailedStatus;
  }
  return undefined;
};

/** The code of a request that no delivery finished within the age bound. */
export const EXPIRED_CODE = "EXPIRED";

/** Whether no later write replaces `status`. */
export const isTerminal = (status: DocumentStatus | undefined): status is FailedStatus =>
  status?.state === "failed" && status.code !== EXPIRED_CODE;

/** Whether `next` may replace `current`. The module comment has the rules. */
export const replaces = (current: DocumentStatus, next: DocumentStatus): boolean => {
  if (current.state === "failed") return !isTerminal(current);
  if (next.state === "ready") return BigInt(next.generation) > BigInt(current.generation);
  return isTerminal(next);
};

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const retryable = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

export type PdfCheck =
  | { ok: true; object: StoredObject; pdfSha256: string }
  | { ok: false; detail: string };

export class QuoteDocumentStore {
  readonly bucket: ObjectStore;
  private readonly now: () => number;

  constructor(bucket: ObjectStore, options: { now?: () => number } = {}) {
    this.bucket = bucket;
    this.now = options.now ?? Date.now;
  }

  /** The time for `updated_at` and rejection records. */
  timestamp() {
    return new Date(this.now()).toISOString();
  }

  /**
   * Creates the PDF of the revision. Returns undefined when an object
   * exists at the key, so the caller must check that object.
   */
  async createPdf(
    revision: DocumentRevision,
    request: { eventId: string; snapshotHash: string },
    pdf: Buffer
  ): Promise<Extract<PdfCheck, { ok: true }> | undefined> {
    const pdfSha256 = sha256(pdf);
    try {
      const object = await this.bucket.createObject(documentKey(revision), pdf, {
        contentType: PDF_CONTENT_TYPE,
        metadata: {
          event_id: request.eventId,
          quote_id: revision.quoteId,
          revision: String(revision.revision),
          snapshot_hash: request.snapshotHash,
          pdf_sha256: pdfSha256,
        },
      });
      return { ok: true, object, pdfSha256 };
    } catch (error) {
      if (error instanceof ObjectExistsError) return undefined;
      throw error;
    }
  }

  /**
   * Checks the PDF that exists at the key of the revision against the
   * request. The detail of a mismatch names the failed check only.
   */
  async checkPdf(
    revision: DocumentRevision,
    request: { eventId: string; snapshotHash: string }
  ): Promise<PdfCheck> {
    const check = await this.findPdf(revision, request);
    if (!check) {
      // The create failed because the object existed, and it is gone now.
      // Only an operator removes a PDF, so try the delivery again.
      throw retryable(
        "DOCUMENT_REMOVED",
        "the document was removed after the create found it"
      );
    }
    return check;
  }

  /**
   * Checks the PDF of the revision against the request as `checkPdf` does.
   * Returns undefined when no object exists at the key.
   */
  async findPdf(
    revision: DocumentRevision,
    request: { eventId: string; snapshotHash: string }
  ): Promise<PdfCheck | undefined> {
    let stored: Awaited<ReturnType<typeof readCurrentObject>>;
    try {
      stored = await readCurrentObject(this.bucket, documentKey(revision), MAX_PDF_BYTES);
    } catch (error) {
      if (!(error instanceof ObjectTooLargeError)) throw error;
      return { ok: false, detail: `the stored document is larger than ${MAX_PDF_BYTES} bytes` };
    }
    if (!stored) return undefined;
    const { object, data } = stored;
    const metadata = object.metadata;
    if (object.contentType !== PDF_CONTENT_TYPE) {
      return { ok: false, detail: "the stored document is not a PDF" };
    }
    if (
      metadata.event_id !== request.eventId ||
      metadata.quote_id !== revision.quoteId ||
      metadata.revision !== String(revision.revision)
    ) {
      return { ok: false, detail: "the stored document belongs to another request" };
    }
    if (metadata.snapshot_hash !== request.snapshotHash) {
      return { ok: false, detail: "the stored document has another snapshot hash" };
    }
    const pdfSha256 = sha256(data);
    if (metadata.pdf_sha256 !== pdfSha256) {
      return { ok: false, detail: "the stored document bytes do not match their digest" };
    }
    return { ok: true, object, pdfSha256 };
  }

  /** The status of the revision. An unreadable status object is absent. */
  async readStatus(revision: DocumentRevision): Promise<DocumentStatus | undefined> {
    return (await this.readStatusObject(statusKey(revision)))?.status;
  }

  /**
   * The live status object at `key` with its parsed status, or undefined
   * when no object exists. An unreadable or oversized status object has no
   * status, so the next `recordStatus` replaces it.
   */
  private async readStatusObject(
    key: string
  ): Promise<{ object: StoredObject; status: DocumentStatus | undefined } | undefined> {
    try {
      const stored = await readCurrentObject(this.bucket, key, MAX_STATUS_BYTES);
      return stored && { object: stored.object, status: parseStatus(stored.data) };
    } catch (error) {
      if (!(error instanceof ObjectTooLargeError)) throw error;
      const object = await this.bucket.getObject(key);
      return object && { object, status: undefined };
    }
  }

  /**
   * Records `next` when `replaces` allows it, and returns the status that
   * the object holds after the call. Each write names the generation that
   * it replaces, so concurrent deliveries cannot lose a terminal status.
   */
  async recordStatus(next: DocumentStatus): Promise<DocumentStatus> {
    const key = statusKey({ quoteId: next.quote_id, revision: next.revision });
    for (let attempt = 0; attempt < STATUS_WRITE_ATTEMPTS; attempt += 1) {
      const stored = await this.readStatusObject(key);
      const current = stored?.status;
      if (current && !replaces(current, next)) return current;
      const data = Buffer.from(JSON.stringify(next));
      const options = { contentType: STATUS_CONTENT_TYPE };
      try {
        await (stored
          ? this.bucket.replaceObject(key, stored.object.generation, data, options)
          : this.bucket.createObject(key, data, options));
        return next;
      } catch (error) {
        // A concurrent delivery wrote the status first. Read it again.
        if (!(error instanceof ObjectExistsError || error instanceof ObjectChangedError)) {
          throw error;
        }
      }
    }
    throw retryable(
      "STATUS_CONFLICT",
      `the status object changed during each of ${STATUS_WRITE_ATTEMPTS} writes`
    );
  }

  /**
   * Stores one rejection record. The key is the Pub/Sub message ID, so a
   * redelivery of a rejected message does not add a second record.
   */
  async recordRejection(record: RejectionRecord): Promise<void> {
    const name = record.message_id ?? randomUUID();
    try {
      await this.bucket.createObject(
        `rejections/${record.function}/${name}.json`,
        Buffer.from(JSON.stringify(record)),
        { contentType: STATUS_CONTENT_TYPE }
      );
    } catch (error) {
      if (!(error instanceof ObjectExistsError)) throw error;
    }
  }
}

/** The store from the environment. Throws for a missing or invalid setting. */
export const quoteDocumentStoreFromEnvironment = (
  env: Record<string, string | undefined> = process.env
): QuoteDocumentStore => {
  const client = buildCloudStorageClientConfig(env);
  const bucket = parseBucketName(QUOTE_DOCUMENTS_BUCKET_ENV, env[QUOTE_DOCUMENTS_BUCKET_ENV]);
  if (!bucket) {
    throw new CloudStorageConfigError(`${QUOTE_DOCUMENTS_BUCKET_ENV} is required`);
  }
  return new QuoteDocumentStore(new CloudStorageBucket(createCloudStorageClient(client), bucket));
};
