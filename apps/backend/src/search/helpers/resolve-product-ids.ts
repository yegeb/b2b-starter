import type {
  RemoteQueryFunction,
  SearchTypes,
} from '@medusajs/framework/types'

import { productIdsForPriceLists, productIdsForPriceSets } from './price-lists'

const RESOLVE_BATCH_SIZE = 200

// Core emits either a single `{ id }` or a batch of them.
function payloadEntries(data: unknown): Record<string, unknown>[] {
  return (Array.isArray(data) ? data : [data]).filter(
    (entry): entry is Record<string, unknown> =>
      Boolean(entry) && typeof entry === 'object'
  )
}

function payloadIds(data: unknown): string[] {
  return payloadEntries(data)
    .map((entry) => entry.id)
    .filter((id): id is string => typeof id === 'string' && Boolean(id))
}

/**
 * `price-list.prices_added`, `price-list.prices_updated` and
 * `price-list.prices_removed` name the price sets whose prices changed.
 */
const PRICE_LIST_PRICE_EVENTS = new Set([
  'price-list.prices_added',
  'price-list.prices_updated',
  'price-list.prices_removed',
])

function payloadPriceSetIds(data: unknown): string[] {
  return payloadEntries(data).flatMap((entry) =>
    Array.isArray(entry.price_set_ids)
      ? entry.price_set_ids.filter(
          (id): id is string => typeof id === 'string' && Boolean(id)
        )
      : []
  )
}

/**
 * The products behind rows of another entity, read through `query.graph`.
 * Deleted rows are soft-deleted, so they're still readable with `withDeleted`,
 * which is how a deleted variant or category still leads back to its products.
 */
async function relatedProductIds(
  query: RemoteQueryFunction,
  entity: string,
  fields: string[],
  ids: string[],
  pick: (row: Record<string, any>) => (string | null | undefined)[],
  withDeleted: boolean
): Promise<string[]> {
  const { data } = await query.graph({
    entity,
    fields,
    filters: { id: ids },
    withDeleted,
  })

  return (data as (Record<string, any> | undefined)[])
    .filter((row): row is Record<string, any> => Boolean(row))
    .flatMap(pick)
    .filter((id): id is string => Boolean(id))
}

/**
 * Deleting a sales channel removes its product links, so the products can no
 * longer be found through `query.graph`. The index still holds the channel on
 * each document, which is what's searched here.
 */
async function productIdsInSalesChannels(
  query: RemoteQueryFunction,
  salesChannelIds: string[]
): Promise<string[]> {
  const ids: string[] = []
  let skip = 0

  while (true) {
    const { search_result: result } = await query.search({
      entity: 'product',
      fields: ['id'],
      filters: { sales_channel_ids: salesChannelIds },
      pagination: { skip, take: RESOLVE_BATCH_SIZE },
    })

    ids.push(...result.hits.map((hit) => hit.id))

    if (result.hits.length < RESOLVE_BATCH_SIZE) {
      return ids
    }

    skip += RESOLVE_BATCH_SIZE
  }
}

/**
 * The products an event affects. A product event carries them directly; an
 * event about a variant, option, tag, category, sales channel or price list
 * is mapped to the products behind it.
 */
export async function resolveProductIds(
  event: { name: string; data: unknown },
  { container: { query } }: SearchTypes.SearchIngestionContext
): Promise<string[]> {
  const ids = payloadIds(event.data)

  if (!ids.length) {
    return []
  }

  const [entity] = event.name.split('.')
  const deleted = event.name.endsWith('.deleted')

  switch (entity) {
    case 'product':
      return ids
    case 'product-variant':
      return relatedProductIds(
        query,
        'product_variant',
        ['product_id'],
        ids,
        (row) => [row.product_id],
        deleted
      )
    case 'product-option':
      return relatedProductIds(
        query,
        'product_option',
        ['product_id'],
        ids,
        (row) => [row.product_id],
        deleted
      )
    case 'product-option-value':
      return relatedProductIds(
        query,
        'product_option_value',
        ['option.product_id'],
        ids,
        (row) => [row.option?.product_id],
        deleted
      )
    case 'product-tag':
      return relatedProductIds(
        query,
        'product_tag',
        ['products.id'],
        ids,
        (row) => (row.products ?? []).map((product: any) => product?.id),
        deleted
      )
    case 'product-category':
      return relatedProductIds(
        query,
        'product_category',
        ['products.id'],
        ids,
        (row) => (row.products ?? []).map((product: any) => product?.id),
        deleted
      )
    case 'sales-channel':
      return productIdsInSalesChannels(query, ids)
    case 'price-list':
      // A price change names its price sets. A price list change, such as
      // its status, dates or deletion, affects every price in the list.
      return PRICE_LIST_PRICE_EVENTS.has(event.name)
        ? productIdsForPriceSets(query, payloadPriceSetIds(event.data))
        : productIdsForPriceLists(query, ids, { withDeleted: deleted })
    default:
      return []
  }
}
