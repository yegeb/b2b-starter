/**
 * Product search index definition. Files under `src/search` are imported by
 * Medusa's search index loader before the app boots; `defineSearchIndex` does
 * the registering, so this file only has to declare the index.
 */
import type { SearchTypes } from '@medusajs/framework/types'
import {
  defineSearchIndex,
  graphConsume,
  graphSeed,
  search,
} from '@medusajs/framework/utils'

import { ProductOptionRow, toOptionValues } from './helpers/option-values'
import { loadPricing, priceFields, toProductPricing } from './helpers/pricing'
import { resolveProductIds } from './helpers/resolve-product-ids'
import { PRODUCT_SEARCH_EVENT_PREFIX } from './helpers/serialized-ingestion'
import { PRODUCT_EVENTS } from './product-events'

const PRODUCT_GRAPH_FIELDS = [
  'id',
  'title',
  'description',
  'handle',
  'thumbnail',
  'status',
  'created_at',
  'sales_channels.id',
  'categories.name',
  'tags.value',
  'options.title',
  'options.values.value',
]

type ProductRow = {
  id: string
  title?: string | null
  description?: string | null
  handle?: string | null
  thumbnail?: string | null
  status?: string | null
  created_at?: string | Date | null
  deleted_at?: string | Date | null
  sales_channels?: ({ id?: string | null } | null)[] | null
  categories?: ({ name?: string | null } | null)[] | null
  tags?: ({ value?: string | null } | null)[] | null
  options?: ProductOptionRow[] | null
}

const productFields = search.define({
  id: search.keyword().filterable().retrievable(),
  // Read by `/store/search` to scope the index; never returned to hits.
  status: search.keyword().filterable().retrievable(false),
  sales_channel_ids: search.keyword().array().filterable().retrievable(false),
  title: search.text().searchable({ weight: 3 }).sortable().retrievable(),
  description: search.text().searchable({ weight: 1 }),
  handle: search.keyword().retrievable(),
  // Returned on hits only: never filtered, sorted or faceted on.
  thumbnail: search.keyword().retrievable(),
  created_at: search.date().sortable().retrievable(),
  category: search.keyword().array().filterable().facetable().retrievable(),
  labels: search.keyword().array().filterable().facetable().retrievable(),
  option_values: search
    .keyword()
    .array()
    .searchable({ weight: 2 })
    .filterable()
    .facetable()
    .retrievable(),
  ...priceFields,
})

type ProductDocument = SearchTypes.InferSearchDocumentType<typeof productFields>

function toDocument(
  product: ProductRow,
  pricing: Parameters<typeof toProductPricing>[0]
): ProductDocument {
  const category = (product.categories ?? [])
    .map((productCategory) => productCategory?.name?.trim())
    .filter((name): name is string => Boolean(name))
  // ASSUMPTION: `labels` is fed by product tags — the only free-form keyword
  // list a product carries here. Swap the source if it means something else.
  const labels = (product.tags ?? [])
    .map((tag) => tag?.value?.trim())
    .filter((value): value is string => Boolean(value))
  const salesChannelIds = (product.sales_channels ?? [])
    .map((salesChannel) => salesChannel?.id?.trim())
    .filter((id): id is string => Boolean(id))

  return {
    id: product.id,
    status: product.status ?? null,
    sales_channel_ids: salesChannelIds,
    title: product.title ?? null,
    description: product.description ?? null,
    handle: product.handle ?? null,
    thumbnail: product.thumbnail ?? null,
    created_at: product.created_at ?? null,
    category,
    labels,
    option_values: toOptionValues(product.options),
    ...toProductPricing(pricing),
  }
}

/**
 * Only published products are indexed. A row that returns no document leaves
 * the index: the helpers turn it into a delete on `consume` and on the
 * catch-up pass.
 */
const source = {
  fields: PRODUCT_GRAPH_FIELDS,
  transform: async (
    rows: ProductRow[],
    context: SearchTypes.SearchIngestionContext
  ) => {
    const pricing = await loadPricing(
      rows.map((row) => row.id),
      context
    )

    return rows.map((row) => toDocument(row, pricing.get(row.id)))
  },
}

/**
 * Everything a document is built from, so a change to any of it re-indexes the
 * products it touches. Only `product.deleted` removes documents: a deleted
 * variant, option, tag, category or price list means the product has to be
 * re-read.
 *
 * The events are listed in `./product-events.ts`. The subscriber in
 * `src/subscribers/product-search-ingestion.ts` ingests them one at a time
 * under a lock, renamed with `PRODUCT_SEARCH_EVENT_PREFIX`, so this index
 * declares and consumes only the prefixed names.
 *
 * - The price list workflows emit the `price-list.*` events, for a
 *   create, update or delete and for prices added, updated or removed.
 * - A price list that reaches its `starts_at` or passes its `ends_at` changes
 *   prices without an event. The worker job in
 *   `src/jobs/refresh-price-list-schedule-search.ts` re-indexes the products
 *   of those price lists.
 * - `linkProductsToSalesChannelWorkflow` and
 *   `batchLinkProductsToCategoryWorkflow` emit `product.updated`, and
 *   `upsertVariantPricesWorkflow` emits `product-variant.updated`.
 *
 * `integration-tests/http/search/` checks each case through `/store/search`.
 */
const consumeProductEvent = graphConsume<typeof productFields, ProductRow>({
  ...source,
  resolve_ids: resolveProductIds,
  is_delete: (event) => event.name === 'product.deleted',
})

export default defineSearchIndex({
  name: 'product',
  entity: 'product',
  primary_key: 'id',
  fields: productFields,
  settings: {
    // Typeahead: completed terms must match in full, the last term is a prefix.
    typo_tolerance: { enabled: true },
  },
  events: PRODUCT_EVENTS.map((event) => PRODUCT_SEARCH_EVENT_PREFIX + event),
  consume: (event, context) => consumeProductEvent(
    { ...event, name: event.name.slice(PRODUCT_SEARCH_EVENT_PREFIX.length) },
    context
  ),
  seed: graphSeed<typeof productFields, ProductRow>(source),
})
