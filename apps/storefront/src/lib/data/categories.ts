"use server"

import { readCatalog } from "@/lib/data/catalog-cache"
import { HttpTypes } from "@medusajs/types"

export const listCategories = async (
  query?: Record<string, any>
): Promise<HttpTypes.StoreProductCategory[]> => {
  const limit = query?.limit || 100

  return readCatalog<{ product_categories: HttpTypes.StoreProductCategory[] }>(
    "/store/product-categories",
    {
      fields:
        "*category_children, *products, *parent_category, *parent_category.parent_category",
      limit,
      ...query,
    },
    { priced: false }
  ).then(({ product_categories }) => product_categories)
}

export const getCategoryByHandle = async (
  categoryHandle: string[]
): Promise<HttpTypes.StoreProductCategory> => {
  const handle = `${categoryHandle.join("/")}`

  return readCatalog<HttpTypes.StoreProductCategoryListResponse>(
    `/store/product-categories`,
    {
      fields: "*category_children, *products",
      handle,
    },
    { priced: false }
  ).then(({ product_categories }) => product_categories[0])
}
