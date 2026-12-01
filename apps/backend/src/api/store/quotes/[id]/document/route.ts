import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import { respondWithQuoteDocumentStatus } from "../../../../utils/quote-document";

/**
 * The document state of the last sent revision of the buyer's quote (task
 * Q3). See `src/api/utils/quote-document.ts`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) =>
  respondWithQuoteDocumentStatus(req, res, {
    customerId: req.auth_context.actor_id,
  });
