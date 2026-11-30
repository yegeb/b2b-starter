import { buildAllowedFields } from "@medusajs/medusa/api/store/utils/allowed-fields";

export const cartFields = [
  "id",
  "*items",
  "*customer",
  "*company",
  "*region",
  "currency_code",
];

/*
  The cart links to its company. The route returns the default fields and
  drops each other requested field, for example the other carts or the
  employees of the company.
*/
export const retrieveCartTransformQueryConfig = {
  defaults: cartFields,
  allowed: buildAllowedFields(cartFields),
  isList: false,
};
