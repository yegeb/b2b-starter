import { useCart } from "@/lib/context/cart-context"
import ItemFull from "@/modules/cart/components/item-full"
import { HttpTypes } from "@medusajs/types"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({ useParams: () => ({ countryCode: "dk" }) }))
vi.mock("@/lib/context/cart-context", () => ({ useCart: vi.fn() }))
vi.mock("@/modules/cart/components/add-note-button", () => ({
  default: () => null,
}))
vi.mock("@/modules/common/components/delete-button", () => ({
  default: () => null,
}))

const item = (quantity: number) =>
  ({
    id: "item_1",
    title: "Laptop",
    quantity,
    unit_price: 100,
    total: 100 * quantity,
    variant: { title: "256 GB / Blue", inventory_quantity: 50 },
  } as unknown as HttpTypes.StoreCartLineItem)

describe("ItemFull", () => {
  it("shows the quantity of each new cart over an unsaved edit", () => {
    vi.mocked(useCart).mockReturnValue({
      handleDeleteItem: vi.fn(),
      handleUpdateCartQuantity: vi.fn(),
    } as unknown as ReturnType<typeof useCart>)
    const { rerender } = render(<ItemFull item={item(2)} currencyCode="eur" />)
    const input = () =>
      screen.getByLabelText("Quantity for 256 GB / Blue") as HTMLInputElement

    fireEvent.change(input(), { target: { value: "7" } })
    rerender(<ItemFull item={item(2)} currencyCode="eur" />)
    expect(input().value).toBe("7")

    rerender(<ItemFull item={item(3)} currencyCode="eur" />)
    expect(input().value).toBe("3")
  })
})
