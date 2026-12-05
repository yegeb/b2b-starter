import ProductFacts from "@/modules/products/components/product-facts"
import ProductPreview from "@/modules/products/components/product-preview"
import { HttpTypes } from "@medusajs/types"
import { render, screen } from "@testing-library/react"
import { ReactNode } from "react"
import { describe, expect, it, vi } from "vitest"

vi.mock("@/modules/common/components/localized-client-link", () => ({
  default: ({ children }: { children: ReactNode }) => <a>{children}</a>,
}))
vi.mock("@/modules/products/components/thumbnail", () => ({
  default: () => null,
}))
vi.mock("@/modules/products/components/product-preview/preview-add-to-cart", () => ({
  default: () => <button>Add to cart</button>,
}))
vi.mock("@/modules/products/components/product-preview/price", () => ({
  default: () => null,
}))
vi.mock("@/lib/util/get-product-price", () => ({
  getProductPrice: () => ({ cheapestPrice: null }),
}))

const region = { id: "reg_1" } as HttpTypes.StoreRegion

const product = (
  variants: Partial<HttpTypes.StoreProductVariant>[]
): HttpTypes.StoreProduct =>
  ({
    id: "prod_1",
    handle: "webcam",
    title: "Webcam",
    variants,
  } as unknown as HttpTypes.StoreProduct)

const renderPreview = async (p: HttpTypes.StoreProduct) =>
  render((await ProductPreview({ product: p, region }))!)

describe("ProductPreview stock label", () => {
  it("shows no stock count when no variant manages inventory", async () => {
    // The listing queries request inventory_quantity only. The Store API
    // leaves it null for a variant that does not manage inventory.
    await renderPreview(
      product([{ inventory_quantity: null }, { inventory_quantity: null }] as never)
    )

    expect(screen.queryByText(/left$/)).toBeNull()
    expect(screen.getByRole("button", { name: "Add to cart" })).toBeTruthy()
  })

  it("shows no stock count when the variants say they do not manage inventory", async () => {
    await renderPreview(product([{ manage_inventory: false, inventory_quantity: 0 }]))

    expect(screen.queryByText(/left$/)).toBeNull()
  })

  it("sums the stock of the variants that manage inventory", async () => {
    await renderPreview(
      product([
        { inventory_quantity: 30 },
        { inventory_quantity: 12 },
        { inventory_quantity: null },
      ] as never)
    )

    expect(screen.getByText("42 left")).toBeTruthy()
  })

  it("shows 0 left in red for managed variants without stock", async () => {
    await renderPreview(product([{ manage_inventory: true, inventory_quantity: 0 }]))

    expect(screen.getByText("0 left")).toBeTruthy()
    expect(screen.getByText("•").className).toContain("text-red-500")
  })
})

describe("ProductFacts stock line", () => {
  it("shows no stock line when no variant manages inventory", () => {
    render(<ProductFacts product={product([{ manage_inventory: false }])} />)

    expect(screen.queryByText(/in stock/)).toBeNull()
  })

  it("shows the stock of the managed variants", () => {
    render(
      <ProductFacts
        product={product([
          { manage_inventory: true, inventory_quantity: 4 },
          { manage_inventory: false, inventory_quantity: null },
        ] as never)}
      />
    )

    expect(screen.getByText(/Limited quantity available \(4 in stock\)/)).toBeTruthy()
  })
})
