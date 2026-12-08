import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  requestStorefrontCatalogRevalidation,
  STOREFRONT_CATALOG_EVENTS,
} from "../utils/storefront-revalidation";

/**
 * Drops the shared catalog cache of every storefront pod after a catalog
 * change (#317). The requests of a burst of events are combined. See
 * `src/utils/storefront-revalidation.ts`.
 */
export default async function storefrontCatalogRevalidation({
  container,
}: SubscriberArgs<unknown>) {
  requestStorefrontCatalogRevalidation(
    container.resolve(ContainerRegistrationKeys.LOGGER)
  );
}

export const config: SubscriberConfig = {
  event: STOREFRONT_CATALOG_EVENTS,
  context: { subscriberId: "storefront-catalog-revalidation" },
};
