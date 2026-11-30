import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import { createStep, StepResponse } from "@medusajs/framework/workflows-sdk";
import { QUOTE_MODULE } from "../../../modules/quote";
import type {
  ObservedQuoteEdit,
  RevertQuoteRevisionInput,
  SendQuoteRevisionInput,
  SendQuoteRevisionResult,
} from "../../../modules/quote/service";
import type { QuoteDocumentSnapshot } from "../../../modules/publication/envelopes";
import type { IQuoteModuleService } from "../../../types";

/**
 * Record the snapshot that the merchant preview shows and return its edit
 * version (task Q1). Run it under the draft order lock.
 */
export const observeQuoteEditStep = createStep(
  "observe-quote-edit",
  async (
    input: { quote_id: string; snapshot: QuoteDocumentSnapshot },
    { container }
  ) => {
    const quoteModule = container.resolve<IQuoteModuleService>(QUOTE_MODULE);
    const observed = await quoteModule.observeQuoteEdit(
      input.quote_id,
      input.snapshot
    );
    return new StepResponse<ObservedQuoteEdit>(observed);
  }
);

/**
 * Commit one merchant send in the quote module transaction (task Q1). The
 * compensation deletes the new revision and restores the quote status while
 * no publisher has claimed the revision. A repeated send that returned an
 * existing revision has nothing to undo.
 */
export const sendQuoteRevisionStep = createStep(
  "send-quote-revision",
  async (input: SendQuoteRevisionInput, { container }) => {
    const quoteModule = container.resolve<IQuoteModuleService>(QUOTE_MODULE);
    const sent = await quoteModule.sendQuoteRevision(input);
    return new StepResponse<
      SendQuoteRevisionResult,
      RevertQuoteRevisionInput & { created: boolean }
    >(sent, {
      id: sent.id,
      quote_id: sent.quote_id,
      from_status: sent.from_status,
      created: sent.created,
    });
  },
  async (sent, { container }) => {
    if (!sent?.created) {
      return;
    }
    const revert: RevertQuoteRevisionInput = {
      id: sent.id,
      quote_id: sent.quote_id,
      from_status: sent.from_status,
    };
    const quoteModule = container.resolve<IQuoteModuleService>(QUOTE_MODULE);
    const reverted = await quoteModule.revertQuoteRevision(revert);
    if (!reverted) {
      container
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(
          `Quote send not reverted quote_id=${revert.quote_id} revision_id=${revert.id}: a publisher claimed the revision, so the send stays committed`
        );
    }
  }
);

/**
 * Refuse a buyer accept when the draft differs from the last sent revision
 * (issue #147). Run it under the draft order lock, before any write.
 */
export const assertQuoteSentSnapshotStep = createStep(
  "assert-quote-sent-snapshot",
  async (
    input: { quote_id: string; snapshot: QuoteDocumentSnapshot },
    { container }
  ) => {
    const quoteModule = container.resolve<IQuoteModuleService>(QUOTE_MODULE);
    await quoteModule.assertQuoteSentSnapshot(input.quote_id, input.snapshot);
    return new StepResponse(void 0);
  }
);
