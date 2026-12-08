import type { ICachingModuleService, MedusaContainer } from "@medusajs/framework/types";
import { FeatureFlag, Modules } from "@medusajs/framework/utils";

/**
 * The Caching Module tag of every cache entry that holds the product. The
 * module computes it from the cached data: `<entity type>:<id>`.
 */
export function productCacheTag(productId: string): string {
  return `Product:${productId}`;
}

/**
 * Clear every cache entry that holds one of the products, such as a store
 * product list with calculated prices.
 *
 * The Caching Module clears entries when a module event reports a change.
 * A price list that starts or ends changes the calculated prices without an
 * event, so the price list schedule pass clears the entries of its products
 * here. The call does nothing when the cache is off.
 */
export async function clearCachedProducts(
  container: MedusaContainer,
  productIds: string[]
): Promise<void> {
  if (!productIds.length || !FeatureFlag.isFeatureEnabled("caching")) {
    return;
  }

  const caching = container.resolve<ICachingModuleService | undefined>(Modules.CACHING, {
    allowUnregistered: true,
  });

  if (!caching) {
    return;
  }

  // Without options the clear removes every entry with these tags, also the
  // entries that opted out of automatic invalidation.
  await caching.clear({ tags: productIds.map(productCacheTag) });
}
