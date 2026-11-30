import { RejectionCode, Topic } from "../shared/contract.ts";
import type { ProcessedEventStore, RejectionRecord } from "../shared/stores.ts";
import {
  createPubSubTrigger,
  type PubSubTriggerOptions,
} from "../shared/trigger.ts";
import {
  documentKey,
  EXPIRED_CODE,
  QUOTE_DOCUMENT_FUNCTION,
  revisionOfEventId,
  STATUS_VERSION,
  type QuoteDocumentStore,
} from "./documents.ts";
import { createQuoteDocumentHandler } from "./handler.ts";

/**
 * The trigger of the quote document function (CMPE 48A task Q2).
 *
 * The objects of the revision are the duplicate guard, so the trigger keeps
 * no receipts: every delivery runs the handler. The create-once PDF and the
 * conditional status writes make a duplicate delivery a check without a
 * second effect, also across function instances. A duplicate therefore logs
 * the outcome `processed`, not `duplicate`.
 */
export const everyDeliveryRuns: ProcessedEventStore = {
  async claim() {
    return { state: "claimed" };
  },
  async complete() {
    return true;
  },
  async release() {},
};

/**
 * Records a rejection. An `EXPIRED` request of a known revision also gets
 * the `failed` status, so the API does not show it as pending forever. The
 * age check runs after the envelope check, so the event ID of an `EXPIRED`
 * record comes from a valid envelope.
 */
export const recordQuoteDocumentRejection = async (
  store: QuoteDocumentStore,
  record: RejectionRecord
): Promise<void> => {
  const revision =
    record.code === RejectionCode.EXPIRED && record.event_id
      ? revisionOfEventId(record.event_id)
      : undefined;
  if (revision) {
    await store.recordStatus({
      version: STATUS_VERSION,
      state: "failed",
      event_id: record.event_id!,
      quote_id: revision.quoteId,
      revision: revision.revision,
      object: documentKey(revision),
      code: EXPIRED_CODE,
      reason: record.reason,
      updated_at: store.timestamp(),
    });
  }
  await store.recordRejection(record);
};

export type QuoteDocumentTriggerOptions = Pick<
  PubSubTriggerOptions<typeof Topic.QUOTE_DOCUMENTS>,
  "logger" | "maxEventAgeMs" | "now"
>;

export const createQuoteDocumentTrigger = (
  store: QuoteDocumentStore,
  options: QuoteDocumentTriggerOptions = {}
) =>
  createPubSubTrigger({
    ...options,
    name: QUOTE_DOCUMENT_FUNCTION,
    topic: Topic.QUOTE_DOCUMENTS,
    receipts: everyDeliveryRuns,
    rejections: { record: (record) => recordQuoteDocumentRejection(store, record) },
    handle: createQuoteDocumentHandler(store),
  });
