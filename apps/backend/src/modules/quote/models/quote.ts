import { model } from "@medusajs/framework/utils";
import { Message } from "./message";
import { QuoteRevision } from "./quote-revision";

export const Quote = model.define("quote", {
  id: model.id({ prefix: "quo" }).primaryKey(),
  status: model
    .enum([
      "pending_merchant",
      "pending_customer",
      "accepted",
      "customer_rejected",
      "merchant_rejected",
    ])
    .default("pending_merchant"),
  customer_id: model.text(),
  draft_order_id: model.text(),
  order_change_id: model.text(),
  cart_id: model.text(),
  /**
   * The edit version of the draft that the merchant reviews (task Q1). The
   * merchant preview and the send read the buyer-visible snapshot of the
   * draft under the draft order lock. When its fingerprint differs from
   * `edit_fingerprint`, the preview adds one to the version and stores the
   * new fingerprint. A send must name the current version, and the draft
   * must still have the stored fingerprint. 0 means that no preview ran.
   */
  edit_version: model.number().default(0),
  /** SHA-256 of the canonical JSON of the last reviewed snapshot. */
  edit_fingerprint: model.text().nullable(),
  messages: model.hasMany(() => Message),
  revisions: model.hasMany(() => QuoteRevision),
});
