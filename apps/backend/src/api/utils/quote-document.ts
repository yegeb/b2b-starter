import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import type { Logger } from "@medusajs/framework/types";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";
import { QUOTE_MODULE } from "../../modules/quote";
import {
  QuoteDocumentUnavailableError,
  type QuoteDocumentReader,
  type QuoteDocumentRevision,
} from "../../modules/quote/documents";
import type QuoteModuleService from "../../modules/quote/service";

/**
 * The quote document routes (CMPE 48A task Q3).
 *
 * | Route                                   | Caller                                   |
 * | --------------------------------------- | ---------------------------------------- |
 * | `GET /store/quotes/:id/document`        | The buyer who owns the quote             |
 * | `GET /store/quotes/:id/document/file`   | The buyer who owns the quote             |
 * | `GET /admin/quotes/:id/document`        | An authenticated merchant (Admin user)   |
 * | `GET /admin/quotes/:id/document/file`   | An authenticated merchant (Admin user)   |
 *
 * The document is the PDF of the last revision that the merchant sent. The
 * routes select it from the revision rows of the quote, never from the
 * request, so a caller cannot name an object key or an earlier revision.
 *
 * The status route answers 202 with `pending` until the function writes a
 * status, 200 with `ready` and the size and digest of the PDF, or 200 with
 * `failed`, its code and the redacted reason. The file route streams the
 * PDF of a `ready` revision through the API with private, no-store caching,
 * and answers 409 for any other state. The API gives out no bucket, key or
 * signed URL, so the bucket stays private to the API identity.
 *
 * A quote that does not exist, or that another buyer owns, gets the same 404
 * as the other Store quote routes. A quote without a sent revision gets a
 * 404 `not_found` with the quote ID that the caller sent.
 */

type QuoteRevisionRow = QuoteDocumentRevision & { status: string };

const revisionFields = [
  "id",
  "revisions.revision",
  "revisions.event_id",
  "revisions.snapshot_hash",
  "revisions.status",
];

/**
 * The last sent revision of quote `quoteId`, within the scope of
 * `customerId` when it is set. Throws the same 404 for a quote that does
 * not exist and for a quote of another customer.
 */
const lastRevision = async (
  req: AuthenticatedMedusaRequest,
  quoteId: string,
  customerId: string | undefined
): Promise<QuoteRevisionRow> => {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const {
    data: [quote],
  } = await query.graph(
    {
      entity: "quote",
      fields: revisionFields,
      filters: customerId
        ? { id: quoteId, customer_id: customerId }
        : { id: quoteId },
    },
    { throwIfKeyNotFound: true }
  );
  const last = (quote.revisions ?? [])
    .filter((row): row is NonNullable<typeof row> => !!row)
    .sort((a, b) => b.revision - a.revision)[0];
  if (!last) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Quote document not found: ${quoteId}`
    );
  }
  return {
    quote_id: quote.id,
    revision: last.revision,
    event_id: last.event_id,
    snapshot_hash: last.snapshot_hash,
    status: last.status,
  };
};

const noStore = (res: MedusaResponse) => {
  res.setHeader("Cache-Control", "private, no-store");
};

/** The reader, or undefined after a 503 when no bucket is configured. */
const documentReader = (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
): QuoteDocumentReader | undefined => {
  const documents = req.scope.resolve<QuoteModuleService>(QUOTE_MODULE)
    .documents;
  if (!documents) {
    noStore(res);
    res.status(503).json({
      type: "unavailable",
      message: "Quote documents are not configured",
    });
  }
  return documents;
};

/**
 * Runs `read` and answers 503 when Cloud Storage fails. The error stays in
 * the log, so no provider detail reaches the caller.
 */
const withStorage = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  revision: QuoteRevisionRow,
  read: () => Promise<void>
) => {
  try {
    await read();
  } catch (error) {
    const logger = req.scope.resolve<Logger>(ContainerRegistrationKeys.LOGGER);
    if (error instanceof QuoteDocumentUnavailableError) {
      logger.error(
        `Quote document ${revision.event_id} cannot be served: ${error.detail}`
      );
      noStore(res);
      res.status(409).json({
        type: "conflict",
        message: "The quote document is not available",
      });
      return;
    }
    logger.error(
      `Quote document ${revision.event_id} storage read failed: ${
        (error as Error)?.message
      }`
    );
    noStore(res);
    res.status(503).json({
      type: "unavailable",
      message: "The quote document is temporarily unavailable",
    });
  }
};

export type QuoteDocumentScope = {
  /** The Store routes set the authenticated customer. */
  customerId?: string;
};

/** `GET .../quotes/:id/document`: the state of the last revision. */
export const respondWithQuoteDocumentStatus = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  scope: QuoteDocumentScope
) => {
  const revision = await lastRevision(req, req.params.id, scope.customerId);
  const documents = documentReader(req, res);
  if (!documents) {
    return;
  }
  await withStorage(req, res, revision, async () => {
    const { state } = await documents.state(revision, revision.status);
    noStore(res);
    res.status(state.state === "pending" ? 202 : 200).json({
      quote_document: {
        quote_id: revision.quote_id,
        revision: revision.revision,
        reference: revision.event_id,
        ...state,
      },
    });
  });
};

/** `GET .../quotes/:id/document/file`: the PDF of a ready revision. */
export const respondWithQuoteDocumentFile = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  scope: QuoteDocumentScope
) => {
  const revision = await lastRevision(req, req.params.id, scope.customerId);
  const documents = documentReader(req, res);
  if (!documents) {
    return;
  }
  await withStorage(req, res, revision, async () => {
    const { state, status } = await documents.state(
      revision,
      revision.status
    );
    if (status?.state !== "ready") {
      noStore(res);
      res.status(409).json({
        type: "conflict",
        message: `The quote document is ${state.state}`,
        state: state.state,
      });
      return;
    }
    const { data } = await documents.readPdf(revision, status);
    noStore(res);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Length", String(data.length));
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="quote-${revision.quote_id}-r${revision.revision}.pdf"`
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.status(200).end(data);
  });
};
