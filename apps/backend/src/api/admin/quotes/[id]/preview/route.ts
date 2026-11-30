import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework";
import { previewMerchantQuoteWorkflow } from "../../../../../workflows/quote/workflows";
import { respondToQuoteConflict } from "../../../../utils/quote-conflict";

/**
 * The merchant preview of a quote (task Q1): the order change preview of its
 * draft order and the edit version to send. The body has the shape of
 * `GET /admin/orders/:id/preview` with an added `edit_version`.
 */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  try {
    const { result } = await previewMerchantQuoteWorkflow(req.scope).run({
      input: { quote_id: req.params.id },
    });
    res.json(result);
  } catch (error) {
    if (!respondToQuoteConflict(error, res)) {
      throw error;
    }
  }
};
