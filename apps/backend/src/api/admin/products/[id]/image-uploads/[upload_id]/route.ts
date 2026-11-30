import type {
  AuthenticatedMedusaRequest,
  MedusaResponse,
} from "@medusajs/framework/http";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";
import { PRODUCT_IMAGE_UPLOAD_FIELDS } from "../query-config";

/** One image upload of the product (CMPE 48A task I1). */
export const GET = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse
) => {
  const { id, upload_id } = req.params;
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY);
  const {
    data: [upload],
  } = await query.graph({
    entity: "product_image_upload",
    fields: PRODUCT_IMAGE_UPLOAD_FIELDS,
    filters: { id: upload_id, product_id: id },
  });
  if (!upload) {
    throw new MedusaError(
      MedusaError.Types.NOT_FOUND,
      `Product image upload ${upload_id} of product ${id} was not found`
    );
  }
  res.json({ product_image_upload: upload });
};
