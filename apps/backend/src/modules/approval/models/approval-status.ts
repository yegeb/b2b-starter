import { model } from "@medusajs/framework/utils";
import { ApprovalStatusType } from "../../../types/approval";

export const ApprovalStatus = model
  .define("approval_status", {
    id: model
      .id({
        prefix: "apprstat",
      })
      .primaryKey(),
    cart_id: model.text(),
    status: model.enum(ApprovalStatusType),
  })
  .indexes([
    {
      // The approval workflows and the cart completion hook read the status
      // of a cart. Without this index each read scans the whole table (#302).
      name: "IDX_approval_status_cart_id",
      on: ["cart_id"],
    },
  ]);
