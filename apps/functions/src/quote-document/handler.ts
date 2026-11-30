import type { QuoteDocumentRequestedEnvelope } from "../shared/contract.ts";
import { reasonOf } from "../shared/redact.ts";
import { PermanentEventError, type EventHandler } from "../shared/trigger.ts";
import {
  documentKey,
  STATUS_VERSION,
  type DocumentRevision,
  type FailedStatus,
  type QuoteDocumentStore,
} from "./documents.ts";
import { renderQuotePdf } from "./render.ts";
import { invalidSnapshotFields, snapshotHash, type DocumentSnapshot } from "./snapshot.ts";

/**
 * The quote document handler (CMPE 48A task Q2). The trigger has checked
 * the envelope, its derived event ID and the age bound.
 *
 * 1. Check the snapshot fields that the PDF shows. An invalid snapshot is a
 *    terminal `INVALID_SNAPSHOT` failure.
 * 2. Hash the snapshot as the producer did, and render the PDF.
 * 3. Create `quotes/<quote_id>/r<revision>.pdf` with `ifGenerationMatch: 0`.
 * 4. If the object exists, accept it only when its metadata matches the
 *    request and its bytes match their digest. Otherwise the revision gets
 *    the terminal `DOCUMENT_MISMATCH` failure, and the object stays.
 * 5. Record the `ready` status with the object generation.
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
    const fail = async (code: string, detail: string): Promise<never> => {
      const stored = await store.recordStatus(
        failedStatus(revision, eventId, code, detail, store.timestamp())
      );
      throw new PermanentEventError(stored.state === "failed" ? stored.code : code, detail);
    };

    const invalid = invalidSnapshotFields(envelope.snapshot);
    if (invalid.length) {
      const listed = invalid.slice(0, MAX_LISTED_FIELDS).join(", ");
      const more = invalid.length > MAX_LISTED_FIELDS ? ` and ${invalid.length - MAX_LISTED_FIELDS} more` : "";
      return fail("INVALID_SNAPSHOT", `missing or invalid snapshot fields: ${listed}${more}`);
    }
    const snapshot = envelope.snapshot as DocumentSnapshot;
    const request = { eventId, snapshotHash: snapshotHash(snapshot) };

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

    const stored =
      (await store.createPdf(revision, request, pdf)) ??
      (await store.checkPdf(revision, request));
    if (!stored.ok) {
      return fail("DOCUMENT_MISMATCH", stored.detail);
    }
    const { info, pdfSha256 } = stored;
    const status = await store.recordStatus({
      version: STATUS_VERSION,
      state: "ready",
      event_id: eventId,
      quote_id: revision.quoteId,
      revision: revision.revision,
      object: info.key,
      generation: info.generation,
      snapshot_hash: request.snapshotHash,
      pdf_sha256: pdfSha256,
      bytes: info.size,
      updated_at: store.timestamp(),
    });
    if (status.state === "failed") {
      // A concurrent delivery recorded a terminal failure first.
      throw new PermanentEventError(status.code, "the revision has a terminal failure status");
    }
    return {
      object: info.key,
      generation: status.generation,
      snapshot_hash: status.snapshot_hash,
    };
  };
