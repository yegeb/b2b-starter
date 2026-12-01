import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { respondWithQuoteDocumentFile } from "../../../../../utils/quote-document";

/**
 * The PDF of the last sent revision of the buyer's quote (task Q3). See
 * `src/api/utils/quote-document.ts`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) =>
  respondWithQuoteDocumentFile(req, res, {
    customerId: req.auth_context.actor_id,
  });
