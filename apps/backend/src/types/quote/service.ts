import {
  BaseFilterable,
  Context,
  FindConfig,
  IModuleService,
} from "@medusajs/framework/types";
import type { QuoteDocumentSnapshot } from "../../modules/publication/envelopes";
import type {
  ObservedQuoteEdit,
  RevertQuoteRevisionInput,
  SendQuoteRevisionInput,
  SendQuoteRevisionResult,
} from "../../modules/quote/service";
import {
  ModuleCreateQuote,
  ModuleCreateQuoteMessage,
  ModuleQuote,
  ModuleQuoteMessage,
  ModuleUpdateQuote,
} from "./module";

export interface ModuleQuoteFilters extends BaseFilterable<ModuleQuoteFilters> {
  q?: string;
  id?: string | string[];
  status?: string | string[];
}

/**
 * The main service interface for the Quote Module.
 */
export interface IQuoteModuleService extends IModuleService {
  /* Entity: Quotes */
  createQuotes(
    data: ModuleCreateQuote,
    sharedContext?: Context
  ): Promise<ModuleQuote>;

  createQuotes(
    data: ModuleCreateQuote[],
    sharedContext?: Context
  ): Promise<ModuleQuote[]>;

  updateQuotes(
    data: ModuleUpdateQuote,
    sharedContext?: Context
  ): Promise<ModuleQuote>;

  updateQuotes(
    data: ModuleUpdateQuote[],
    sharedContext?: Context
  ): Promise<ModuleQuote[]>;

  listQuotes(
    filters?: ModuleQuoteFilters,
    config?: FindConfig<ModuleQuote>,
    sharedContext?: Context
  ): Promise<ModuleQuote[]>;

  deleteQuotes(ids: string[], sharedContext?: Context): Promise<void>;

  /* Merchant send (task Q1) */

  observeQuoteEdit(
    quoteId: string,
    snapshot: QuoteDocumentSnapshot,
    sharedContext?: Context
  ): Promise<ObservedQuoteEdit>;

  sendQuoteRevision(
    input: SendQuoteRevisionInput,
    sharedContext?: Context
  ): Promise<SendQuoteRevisionResult>;

  revertQuoteRevision(
    input: RevertQuoteRevisionInput,
    sharedContext?: Context
  ): Promise<boolean>;

  assertQuoteSentSnapshot(
    quoteId: string,
    snapshot: QuoteDocumentSnapshot,
    sharedContext?: Context
  ): Promise<void>;

  /* Entity: Message */

  createMessages(
    data: ModuleCreateQuoteMessage,
    sharedContext?: Context
  ): Promise<ModuleQuoteMessage>;

  deleteMessages(ids: string[], sharedContext?: Context): Promise<void>;
}
