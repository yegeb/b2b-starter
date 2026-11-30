import {
  AdminOrderPreview,
  FindParams,
  PaginatedResponse,
} from "@medusajs/framework/types";
import { QueryQuote } from "./query";
import { ModuleQuoteFilters } from "./service";

/* Filters */

export interface QuoteFilterParams extends FindParams, ModuleQuoteFilters {}

/* Admin */
export type AdminQuoteResponse = {
  quote: QueryQuote;
};

/** `GET /admin/quotes/:id/preview` (task Q1). */
export type AdminQuotePreviewResponse = {
  order: AdminOrderPreview;
  /** Send this edit version to send the previewed content. */
  edit_version: number;
};

/** `POST /admin/quotes/:id/send` (task Q1). */
export type AdminSendQuote = {
  edit_version: number;
};

/** One sent revision with its frozen buyer-visible snapshot. */
export type AdminQuoteRevision = {
  id: string;
  quote_id: string;
  revision: number;
  event_id: string;
  edit_version: number;
  from_status: "pending_merchant" | "customer_rejected";
  snapshot: Record<string, unknown>;
  snapshot_hash: string;
  sent_at: string;
};

export type AdminSendQuoteResponse = AdminQuoteResponse & {
  revision: AdminQuoteRevision;
};

export type AdminQuotesResponse = PaginatedResponse<{
  quotes: QueryQuote[];
}>;

export type AdminCreateQuoteMessage = {
  text: string;
  item_id?: string;
};

/* Store */

export type StoreQuoteResponse = {
  quote: QueryQuote;
};

export type StoreQuotesResponse = PaginatedResponse<{
  quotes: QueryQuote[];
}>;

export type StoreQuotePreviewResponse = {
  quote: QueryQuote & {
    order_preview: AdminOrderPreview;
  };
};

export type StoreCreateQuote = {
  cart_id: string;
};

export type StoreCreateQuoteMessage = {
  text: string;
  item_id?: string;
};
