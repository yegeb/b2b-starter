import type { QuoteDocumentRequestedEnvelope } from "../shared/contract.ts";
import { reasonOf } from "../shared/redact.ts";
import { PermanentEventError, type EventHandler } from "../shared/trigger.ts";
import {
  documentKey,
  isTerminal,
  MAX_PDF_BYTES,
  STATUS_VERSION,
  type DocumentRevision,
  type FailedStatus,
  type PdfCheck,
  type QuoteDocumentStore,
} from "./documents.ts";
import { renderQuotePdf } from "./render.ts";
import { invalidSnapshotFields, snapshotHash, type DocumentSnapshot } from "./snapshot.ts";

/**
 * The quote document handler (CMPE 48A task Q2). The trigger has checked
 * the envelope, its derived event ID and the age bound.
 *
 * 1. Hash the snapshot as the producer did. If
 *    `quotes/<quote_id>/r<revision>.pdf` exists and its metadata and bytes
 *    match the request, record `ready` without a new render. A replay of a
 *    ready revision thus stays ready.
 * 2. If the revision has a terminal failure status, reject the delivery
 *    without a render, so a failed revision never gets a PDF object.
 * 3. Check the snapshot fields that the PDF shows. An invalid snapshot is a
 *    terminal `INVALID_SNAPSHOT` failure.
 * 4. If the object exists and does not match the request, the revision gets
 *    the terminal `DOCUMENT_MISMATCH` failure, and the object stays.
 * 5. Render the PDF and create the object with `ifGenerationMatch: 0`. If a
 *    concurrent delivery created it first, check that object as in step 4.
 * 6. Record the `ready` status with the object generation.
 *
 * A storage error is not terminal: the trigger answers with a retry. A
 * terminal failure records the `failed` status before the trigger records
 * the rejection, so the API can show it.
 */

const MAX_LISTED_FIELDS = 10;

export const failedStatus = (
  revision: DocumentRevision,
  eventId: string,
  code: string,
  detail: string,
  updatedAt: string
): FailedStatus => ({
  version: STATUS_VERSION,
  state: "failed",
  event_id: eventId,
  quote_id: revision.quoteId,
  revision: revision.revision,
  object: documentKey(revision),
  code,
  reason: reasonOf(code, detail),
  updated_at: updatedAt,
});

export const createQuoteDocumentHandler =
  (store: QuoteDocumentStore): EventHandler<QuoteDocumentRequestedEnvelope> =>
  async (envelope) => {
    const revision = { quoteId: envelope.quote_id, revision: envelope.revision };
    const eventId = envelope.event_id;
    const request = { eventId, snapshotHash: snapshotHash(envelope.snapshot) };
    const fail = async (code: string, detail: string): Promise<never> => {
      const stored = await store.recordStatus(
        failedStatus(revision, eventId, code, detail, store.timestamp())
      );
      throw new PermanentEventError(stored.state === "failed" ? stored.code : code, detail);
    };

    const markReady = async ({ object, pdfSha256 }: Extract<PdfCheck, { ok: true }>) => {
      const status = await store.recordStatus({
        version: STATUS_VERSION,
        state: "ready",
        event_id: eventId,
        quote_id: revision.quoteId,
        revision: revision.revision,
        object: object.key,
        generation: object.generation,
        snapshot_hash: request.snapshotHash,
        pdf_sha256: pdfSha256,
        bytes: object.size,
        updated_at: store.timestamp(),
      });
      if (status.state === "failed") {
        // A concurrent delivery recorded a terminal failure first.
        throw new PermanentEventError(status.code, "the revision has a terminal failure status");
      }
      return {
        object: object.key,
        generation: status.generation,
        snapshot_hash: status.snapshot_hash,
      };
    };

    const existing = await store.findPdf(revision, request);
    if (existing?.ok) return markReady(existing);

    const current = await store.readStatus(revision);
    if (isTerminal(current)) {
      throw new PermanentEventError(current.code, "the revision has a terminal failure status");
    }

    const invalid = invalidSnapshotFields(envelope.snapshot);
    if (invalid.length) {
      const listed = invalid.slice(0, MAX_LISTED_FIELDS).join(", ");
      const more = invalid.length > MAX_LISTED_FIELDS ? ` and ${invalid.length - MAX_LISTED_FIELDS} more` : "";
      return fail("INVALID_SNAPSHOT", `missing or invalid snapshot fields: ${listed}${more}`);
    }
    if (existing) return fail("DOCUMENT_MISMATCH", existing.detail);
    const snapshot = envelope.snapshot as DocumentSnapshot;

    let pdf: Buffer;
    try {
      pdf = await renderQuotePdf({
        quoteId: envelope.quote_id,
        revision: envelope.revision,
        sentAt: envelope.occurred_at,
        snapshot,
      });
    } catch (error) {
      // The input is the same on each delivery, so a retry fails again.
      // The message of the error can hold snapshot text, so it is not kept.
      const name = error instanceof Error ? error.name : typeof error;
      return fail("RENDER_FAILED", `the PDF renderer threw ${name}`);
    }
    if (pdf.length > MAX_PDF_BYTES) {
      // A replay could not read it back, so the revision never gets it.
      return fail("RENDER_FAILED", `the PDF is larger than ${MAX_PDF_BYTES} bytes`);
    }

    const stored =
      (await store.createPdf(revision, request, pdf)) ??
      (await store.checkPdf(revision, request));
    if (!stored.ok) {
      return fail("DOCUMENT_MISMATCH", stored.detail);
    }
    return markReady(stored);
  };
