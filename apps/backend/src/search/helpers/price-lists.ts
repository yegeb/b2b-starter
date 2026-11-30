import type { RemoteQueryFunction } from '@medusajs/framework/types'

const PRICE_SET_BATCH_SIZE = 500

/** The part of Query that these helpers call. */
export type GraphQuery = Pick<RemoteQueryFunction, 'graph'>

const uniqueIds = (ids: (string | null | undefined)[]): string[] =>
  Array.from(new Set(ids.filter((id): id is string => Boolean(id))))

/**
 * The products whose variants use the given price sets. A variant reaches
 * its price set through the `product_variant_price_set` link.
 */
export async function productIdsForPriceSets(
  query: GraphQuery,
  priceSetIds: (string | null | undefined)[]
): Promise<string[]> {
  const ids = uniqueIds(priceSetIds)
  const productIds: (string | null | undefined)[] = []

  for (let start = 0; start < ids.length; start += PRICE_SET_BATCH_SIZE) {
    const { data } = await query.graph({
      entity: 'product_variant_price_set',
      fields: ['variant.product_id'],
      filters: { price_set_id: ids.slice(start, start + PRICE_SET_BATCH_SIZE) },
    })

    productIds.push(
      ...(data as ({ variant?: { product_id?: string | null } | null } | undefined)[]).map(
        (row) => row?.variant?.product_id
      )
    )
  }

  return uniqueIds(productIds)
}

/**
 * The products that have a price in the given price lists.
 *
 * Deleting a price list soft-deletes its prices too, so `withDeleted` still
 * finds the products of a deleted price list.
 */
export async function productIdsForPriceLists(
  query: GraphQuery,
  priceListIds: string[],
  { withDeleted = false }: { withDeleted?: boolean } = {}
): Promise<string[]> {
  if (!priceListIds.length) {
    return []
  }

  const { data } = await query.graph({
    entity: 'price',
    fields: ['price_set_id'],
    filters: { price_list_id: priceListIds },
    withDeleted,
  })

  return productIdsForPriceSets(
    query,
    (data as ({ price_set_id?: string | null } | undefined)[]).map(
      (price) => price?.price_set_id
    )
  )
}
