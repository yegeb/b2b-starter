import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { customerAcceptQuoteWorkflow } from "../../../../../workflows/quote/workflows";
import { respondToQuoteConflict } from "../../../../utils/quote-conflict";
import { AcceptQuoteType } from "../../validators";

export const POST = async (
  req: AuthenticatedMedusaRequest<AcceptQuoteType>,
  res: MedusaResponse
) => {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const { id } = req.params;

  try {
    await customerAcceptQuoteWorkflow(req.scope).run({
      input: {
        ...req.validatedBody,
        quote_id: id,
        customer_id: req.auth_context.actor_id,
      },
    });
  } catch (error) {
    // A draft that changed after the send (issue #147) or a busy draft.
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
      filters: { id, customer_id: req.auth_context.actor_id },
    },
    { throwIfKeyNotFound: true }
  );

  return res.json({ quote });
};
