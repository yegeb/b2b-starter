import { model } from "@medusajs/framework/utils";
import { ApprovalStatusType, ApprovalType } from "../../../types/approval";

export const Approval = model
  .define("approval", {
    id: model
      .id({
        prefix: "appr",
      })
      .primaryKey(),
    cart_id: model.text(),
    type: model.enum(ApprovalType),
    status: model.enum(ApprovalStatusType),
    created_by: model.text(),
    handled_by: model.text().nullable(),
  })
  .indexes([
    {
      // The approval workflows and the store routes read the approvals of a
      // cart. Without this index each read scans the whole table (#302).
      name: "IDX_approval_cart_id",
      on: ["cart_id"],
    },
  ]);
