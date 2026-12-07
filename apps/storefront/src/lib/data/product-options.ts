"use server"

import { readCatalog } from "@/lib/data/catalog-cache"
import { HttpTypes } from "@medusajs/types"

export const listGlobalProductOptions = async (): Promise<
  HttpTypes.StoreProductOption[]
> => {
  return readCatalog<{ product_options: HttpTypes.StoreProductOption[] }>(
    `/store/product-options`,
    {
      is_exclusive: false,
      fields: "*values",
      limit: 100,
    },
    { priced: false }
  ).then(({ product_options }) => product_options)
}
