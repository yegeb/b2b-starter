import { HttpTypes } from "@medusajs/types"

export const isVariantInStock = (
  variant: HttpTypes.StoreProductVariant | undefined
) =>
  !!variant &&
  (!variant.manage_inventory ||
    !!variant.allow_backorder ||
    (variant.inventory_quantity ?? 0) > 0)

// A variant manages inventory when the API says so. A listing query that does
// not request `manage_inventory` still gets `inventory_quantity`, which the
// Store API sets only for variants that manage inventory and leaves null for
// the others.
const managesInventory = (variant: HttpTypes.StoreProductVariant) =>
  variant.manage_inventory ?? typeof variant.inventory_quantity === "number"

// The summed stock of the variants that manage inventory, or null when no
// variant manages inventory, so the product has no stock count to show.
export const getManagedInventoryQuantity = (
  product: HttpTypes.StoreProduct
): number | null => {
  const managed = product.variants?.filter(managesInventory) ?? []

  if (!managed.length) {
    return null
  }

  return managed.reduce(
    (acc, variant) => acc + (variant.inventory_quantity ?? 0),
    0
  )
}
