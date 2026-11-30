import * as functions from "@google-cloud/functions-framework";
import { PRODUCT_IMAGE_FUNCTION_NAME, processProductImage } from "./image/index.ts";
import { quoteDocumentStoreFromEnvironment } from "./quote-document/documents.ts";
import { createQuoteDocumentTrigger } from "./quote-document/trigger.ts";

/**
 * The functions of the B2B starter.
 *
 * Task E4 adds the shared Pub/Sub trigger in `./shared`. The notification
 * function (N2) and the quote document function (Q2) register their handlers
 * here with `functions.cloudEvent` and `createPubSubTrigger`.
 *
 * Task I3 registers the image function `processProductImage`. A Cloud
 * Storage trigger on the private originals bucket calls it with
 * `google.cloud.storage.object.v1.finalized` events.
 */
functions.cloudEvent(PRODUCT_IMAGE_FUNCTION_NAME, processProductImage);

export * from "./shared/index.ts";
export * from "./image/index.ts";

/**
 * The quote document function (task Q2). The store reads its settings at
 * the first delivery, so a deployment of another function from this source
 * does not need them. A missing setting fails each delivery, and Pub/Sub
 * keeps the message until an operator corrects the setting.
 */
let quoteDocumentTrigger: ReturnType<typeof createQuoteDocumentTrigger> | undefined;
functions.cloudEvent("quoteDocument", async (event: unknown) => {
  quoteDocumentTrigger ??= createQuoteDocumentTrigger(quoteDocumentStoreFromEnvironment());
  await quoteDocumentTrigger.cloudEventFunction(event);
});
