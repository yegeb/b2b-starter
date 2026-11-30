import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework";
import { PRODUCT_EVENTS } from "../search/product-events";
import { ingestProductSearchEvent } from "../search/helpers/serialized-ingestion";

export default async function productSearchIngestion({
  event,
  container,
}: SubscriberArgs<unknown>) {
  await ingestProductSearchEvent(container, event);
}

export const config: SubscriberConfig = {
  event: PRODUCT_EVENTS,
};
