import "server-only"

import { MEDUSA_BACKEND_URL, sdk } from "@/lib/config"
import { getAuthHeaders } from "@/lib/data/cookies"
import { CatalogStore } from "@/lib/util/catalog-store"
import { FetchError } from "@medusajs/js-sdk"
import { cache } from "react"

/**
 * Shared catalog cache (#317).
 *
 * Catalog reads (products, categories, collections, regions and product
 * options) are cached once for every visitor who gets the same response,
 * instead of being sent to the Store API for each page view. The key is the
 * request and the price scope:
 *
 * - The Store API computes a product price from the region and currency (the
 *   `region_id` of the request), the sales channels of the publishable key,
 *   and the customer groups of the signed-in customer (Medusa's
 *   `setPricingContext`). Price lists select buyers by customer group, and a
 *   company's employees are in the company's customer group.
 * - So a buyer's price scope is the sorted set of the customer's group IDs.
 *   Buyers of the same groups share entries, buyers of other groups never do.
 *   A visitor who is not signed in, or a customer in no group, gets the
 *   `public` scope: the Store API prices both without customer groups.
 * - Reads without prices (categories, collections, regions, product options)
 *   are the same for everyone, use the `public` scope and never send the
 *   customer's token.
 *
 * Carts, orders, quotes, approvals, companies and the customer are never
 * read through this module.
 *
 * Each storefront process keeps its own bounded store (CatalogStore). The
 * backend calls the revalidation route (`app/api/revalidate`) of every
 * storefront pod when a product, price, price list, category, collection or
 * region changes, which empties the store. Entries also expire after
 * CATALOG_FRESH_SECONDS, as product pages do. An expired entry is served only
 * when the API fails to replace it, for at most CATALOG_MAX_STALE_SECONDS.
 */
export const CATALOG_FRESH_SECONDS = 60
const CATALOG_MAX_STALE_SECONDS = 600
const CATALOG_MAX_BYTES = 64 * 1024 * 1024

// One store per process. Next.js can load a server module more than once
// (for pages, route handlers and server actions), so the store lives on
// globalThis, where the revalidation route empties the same instance.
const STORE_KEY = Symbol.for("b2b-starter.catalog-store")

export function getCatalogStore(): CatalogStore {
  const scope = globalThis as typeof globalThis & {
    [STORE_KEY]?: CatalogStore
  }
  scope[STORE_KEY] ??= new CatalogStore({
    maxBytes: CATALOG_MAX_BYTES,
    freshMs: CATALOG_FRESH_SECONDS * 1000,
    maxStaleMs: CATALOG_MAX_STALE_SECONDS * 1000,
  })
  return scope[STORE_KEY]
}

export type PriceScope =
  // Shared entries keyed by `key`. `headers` authenticate the read on a miss.
  | { kind: "shared"; key: string; headers: Record<string, string> }
  // The customer's groups could not be read: read without the cache.
  | { kind: "direct"; headers: Record<string, string> }

type SharedScope = Extract<PriceScope, { kind: "shared" }>

const PUBLIC_SCOPE: SharedScope = { kind: "shared", key: "public", headers: {} }

class PriceScopeChanged extends Error {}

/**
 * The customer group IDs of the signed-in customer, sorted, or null when the
 * token is not accepted (the Store API then prices as for a visitor).
 */
async function readCustomerGroupIds(
  headers: Record<string, string>
): Promise<string[] | null> {
  try {
    const { customer } = await sdk.client.fetch<{
      customer: { groups?: { id: string }[] | null }
    }>(`/store/customers/me`, {
      method: "GET",
      query: { fields: "id,groups.id" },
      headers,
      cache: "no-store",
    })
    return [...new Set((customer.groups ?? []).map((group) => group.id))].sort()
  } catch (error) {
    if (error instanceof FetchError && error.status === 401) {
      return null
    }
    throw error
  }
}

function groupScopeKey(groupIds: string[]): string {
  return `groups:${groupIds.join(",")}`
}

/**
 * The price scope of the current request, read once per request.
 */
export const getPriceScope = cache(async (): Promise<PriceScope> => {
  const auth = await getAuthHeaders()

  if (!("authorization" in auth)) {
    return PUBLIC_SCOPE
  }

  let groupIds: string[] | null
  try {
    groupIds = await readCustomerGroupIds(auth)
  } catch {
    // Without the groups the scope is unknown. Read with the customer's own
    // token and without the cache, as before the shared cache.
    return { kind: "direct", headers: auth }
  }

  if (!groupIds?.length) {
    return PUBLIC_SCOPE
  }

  return { kind: "shared", key: groupScopeKey(groupIds), headers: auth }
})

/** JSON with sorted object keys, so equal queries give equal cache keys. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`
  }
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(",")}}`
  }
  return JSON.stringify(value) ?? "null"
}

function request<T>(
  path: string,
  query: Record<string, unknown>,
  headers: Record<string, string>
): Promise<T> {
  return sdk.client.fetch<T>(path, {
    method: "GET",
    query,
    headers,
    cache: "no-store",
  })
}

/**
 * Reads a catalog route through the shared cache.
 *
 * `priced` reads depend on the price scope of the request. Other reads are
 * the same for every visitor and never send the customer's token.
 */
export async function readCatalog<T>(
  path: string,
  query: Record<string, unknown>,
  { priced }: { priced: boolean }
): Promise<T> {
  const scope = priced ? await getPriceScope() : PUBLIC_SCOPE

  if (scope.kind === "direct") {
    return request<T>(path, query, scope.headers)
  }

  const key = [
    // Entries of another API or sales channel never match.
    MEDUSA_BACKEND_URL,
    process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
    scope.key,
    path,
    stableStringify(query),
  ].join("\n")

  try {
    return await getCatalogStore().read<T>(key, async () => {
      const result = await request<T>(path, query, scope.headers)

      // A customer who moved to other groups between the scope read and this
      // read got the prices of the new groups. Do not store them under the
      // old groups. Only a cache miss pays for this second read.
      if (scope.key !== PUBLIC_SCOPE.key) {
        const groupIds = await readCustomerGroupIds(scope.headers)
        if (!groupIds?.length || groupScopeKey(groupIds) !== scope.key) {
          throw new PriceScopeChanged()
        }
      }

      return result
    })
  } catch (error) {
    if (error instanceof PriceScopeChanged) {
      return request<T>(path, query, scope.headers)
    }
    throw error
  }
}
