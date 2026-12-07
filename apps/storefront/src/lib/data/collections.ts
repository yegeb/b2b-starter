"use server"

import { readCatalog } from "@/lib/data/catalog-cache"
import { HttpTypes } from "@medusajs/types"

export const retrieveCollection = async (id: string) => {
  return readCatalog<{ collection: HttpTypes.StoreCollection }>(
    `/store/collections/${id}`,
    {},
    { priced: false }
  ).then(({ collection }) => collection)
}

export const listCollections = async (
  queryParams: Record<string, string> = {}
): Promise<{ collections: HttpTypes.StoreCollection[]; count: number }> => {
  queryParams.limit = queryParams.limit || "100"
  queryParams.offset = queryParams.offset || "0"

  return readCatalog<{
    collections: HttpTypes.StoreCollection[]
    count: number
  }>("/store/collections", queryParams, { priced: false }).then(
    ({ collections }) => ({ collections, count: collections.length })
  )
}

export const getCollectionByHandle = async (
  handle: string
): Promise<HttpTypes.StoreCollection> => {
  return readCatalog<HttpTypes.StoreCollectionListResponse>(
    `/store/collections`,
    { handle },
    { priced: false }
  ).then(({ collections }) => collections[0])
}
