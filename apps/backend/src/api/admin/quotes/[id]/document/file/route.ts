import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { respondWithQuoteDocumentFile } from "../../../../../utils/quote-document";

/**
 * The PDF of the last sent revision of a quote, for a merchant (task Q3).
 * See `src/api/utils/quote-document.ts`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => respondWithQuoteDocumentFile(req, res, {});
