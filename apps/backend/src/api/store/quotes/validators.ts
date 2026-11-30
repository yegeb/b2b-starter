import {
  createFindParams,
  createOperatorMap,
} from "@medusajs/medusa/api/utils/validators";
import { z } from "@medusajs/framework/zod";

/**
 * The quote revisions and the merchant edit version stay internal. A buyer
 * request for any of them, or for every quote column, is refused with 400.
 */
const internalQuoteFields = ["revisions", "edit_version", "edit_fingerprint"];

const requestsInternalQuoteField = (field: string) => {
  const path = field.trim().replace(/^[+-]/, "").replace(/^\*/, "");
  return (
    path === "" ||
    path === "*" ||
    path.split(".").some((segment) => internalQuoteFields.includes(segment))
  );
};

export type GetQuoteParamsType = z.infer<typeof GetQuoteParams>;
export const GetQuoteParams = createFindParams({
  limit: 15,
  offset: 0,
})
  .merge(
    z.object({
      q: z.string().optional(),
      id: z
        .union([z.string(), z.array(z.string()), createOperatorMap()])
        .optional(),
      draft_order_id: z
        .union([z.string(), z.array(z.string()), createOperatorMap()])
        .optional(),
      status: z
        .union([z.string(), z.array(z.string()), createOperatorMap()])
        .optional(),
      created_at: createOperatorMap().optional(),
      updated_at: createOperatorMap().optional(),
    })
  )
  .strict()
  .refine(
    ({ fields }) =>
      !fields?.split(",").filter(Boolean).some(requestsInternalQuoteField),
    { message: "The requested quote fields are not available", path: ["fields"] }
  );

export type CreateQuoteType = z.infer<typeof CreateQuote>;
export const CreateQuote = z
  .object({
    cart_id: z.string().min(1),
  })
  .strict();

export type AcceptQuoteType = z.infer<typeof AcceptQuote>;
export const AcceptQuote = z.object({}).strict();

export type RejectQuoteType = z.infer<typeof RejectQuote>;
export const RejectQuote = z.object({}).strict();

export type StoreCreateQuoteMessageType = z.infer<
  typeof StoreCreateQuoteMessage
>;
export const StoreCreateQuoteMessage = z
  .object({
    text: z.string(),
    item_id: z.string().nullish(),
  })
  .strict();
