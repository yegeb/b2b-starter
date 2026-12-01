import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { respondWithQuoteDocumentStatus } from "../../../../utils/quote-document";

/**
 * The document state of the last sent revision of a quote, for a merchant
 * (task Q3). See `src/api/utils/quote-document.ts`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => respondWithQuoteDocumentStatus(req, res, {});
