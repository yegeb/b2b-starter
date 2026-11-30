import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { merchantSendQuoteWorkflow } from "../../../../../workflows/quote/workflows";
import { respondToQuoteConflict } from "../../../../utils/quote-conflict";
import { AdminSendQuoteType } from "../../validators";

/**
 * Send a quote to the customer (task Q1). The body names the edit version of
 * the merchant preview. The response holds the quote and the sent revision
 * with its frozen snapshot. A repeated request for the same send returns the
 * same revision. A stale edit version gets 409 and writes nothing.
 */
export const POST = async (
  req: AuthenticatedMedusaRequest<AdminSendQuoteType>,
  res: MedusaResponse
) => {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const { id } = req.params;

  let sent;
  try {
    ({ result: sent } = await merchantSendQuoteWorkflow(req.scope).run({
      input: {
        quote_id: id,
        edit_version: req.validatedBody.edit_version,
      },
    }));
  } catch (error) {
    if (respondToQuoteConflict(error, res)) {
      return;
    }
    throw error;
  }

  const {
    data: [quote],
  } = await query.graph(
    {
      entity: "quote",
      fields: req.queryConfig.fields,
      filters: { id },
    },
    { throwIfKeyNotFound: true }
  );

  res.json({
    quote,
    revision: {
      id: sent.id,
      quote_id: sent.quote_id,
      revision: sent.revision,
      event_id: sent.event_id,
      edit_version: sent.edit_version,
      from_status: sent.from_status,
      snapshot: sent.snapshot,
      snapshot_hash: sent.snapshot_hash,
      sent_at: sent.sent_at,
    },
  });
};
