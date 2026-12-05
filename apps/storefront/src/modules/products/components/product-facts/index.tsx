import {
  CheckCircleSolid,
  ExclamationCircleSolid,
  InformationCircleSolid,
} from "@medusajs/icons"
import { getManagedInventoryQuantity } from "@/lib/util/inventory"
import { HttpTypes } from "@medusajs/types"

const ProductFacts = ({ product }: { product: HttpTypes.StoreProduct }) => {
  const inventoryQuantity = getManagedInventoryQuantity(product)

  return (
    <div className="flex flex-col gap-y-2 w-full">
      {inventoryQuantity !== null && (inventoryQuantity > 10 ? (
        <span className="flex items-center gap-x-2 text-neutral-600 text-sm">
          <CheckCircleSolid className="text-green-500" /> Can be shipped
          immediately ({inventoryQuantity} in stock)
        </span>
      ) : (
        <span className="flex items-center gap-x-2 text-neutral-600 text-sm ">
          <ExclamationCircleSolid className="text-orange-500" />
          Limited quantity available ({inventoryQuantity} in stock)
        </span>
      ))}
      <span className="flex items-center gap-x-2 text-neutral-600 text-sm">
        {product.mid_code && (
          <>
            <InformationCircleSolid />
            MID: {product.mid_code}
          </>
        )}
      </span>
    </div>
  )
}

export default ProductFacts
