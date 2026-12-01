import CategoryList from "@/modules/store/components/refinement-list/category-list"
import PriceRangeFacet from "@/modules/store/components/search/price-range-facet"
import { HttpTypes } from "@medusajs/types"
import { fireEvent, render, screen } from "@testing-library/react"
import { useRange } from "react-instantsearch"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/navigation", () => ({
  usePathname: () => "/dk/store",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ countryCode: "dk" }),
}))
// The accordion section only wraps the slider.
vi.mock("@/modules/store/components/search/facet-section", () => ({
  default: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock("react-instantsearch", () => ({ useRange: vi.fn() }))
vi.mock("@/lib/search-client", () => ({
  indexedCurrency: (currencyCode: string) => currencyCode,
  priceAttribute: (field: string, currencyCode: string) =>
    `${field}_${currencyCode}`,
}))

const category = (
  id: string,
  name: string,
  parent_category_id: string | null,
  children: string[] = []
) =>
  ({
    id,
    name,
    handle: id,
    parent_category_id,
    category_children: children.map((childId) => ({ id: childId })),
    products: [],
  } as unknown as HttpTypes.StoreProductCategory)

const computers = category("computers", "Computers", null, ["laptops"])
const laptops = category("laptops", "Laptops", "computers", ["ultrabooks"])
const ultrabooks = category("ultrabooks", "Ultrabooks", "laptops")
const phones = category("phones", "Phones", null, ["foldables"])
const foldables = category("foldables", "Foldables", "phones")
const categories = [computers, laptops, ultrabooks, phones, foldables]

const shown = (name: string) => screen.queryByText(`${name} (0)`) !== null

describe("CategoryList", () => {
  it("expands the path to each new current category and keeps open ones", () => {
    const { rerender } = render(<CategoryList categories={categories} />)
    expect(shown("Laptops")).toBe(false)

    fireEvent.click(screen.getAllByRole("button")[1])
    expect(shown("Foldables")).toBe(true)

    rerender(
      <CategoryList categories={categories} currentCategory={ultrabooks} />
    )
    expect(shown("Laptops")).toBe(true)
    expect(shown("Ultrabooks")).toBe(true)
    expect(shown("Foldables")).toBe(true)
  })
})

describe("PriceRangeFacet", () => {
  const refine = vi.fn()

  const facet = (max: number) => {
    vi.mocked(useRange).mockReturnValue({
      start: [-Infinity, Infinity],
      range: { min: 0, max },
      refine,
    } as unknown as ReturnType<typeof useRange>)

    return <PriceRangeFacet currencyCode="eur" />
  }

  const release = (label: string, value: number) => {
    const input = screen.getByLabelText(label) as HTMLInputElement
    input.value = String(value)
    input.dispatchEvent(new Event("change"))
  }

  it("refines with the bounds of the latest render when a thumb is released", () => {
    const { rerender } = render(facet(1000))

    release("Maximum price", 1000)
    expect(refine).toHaveBeenLastCalledWith([undefined, undefined])

    rerender(facet(2000))
    release("Maximum price", 1000)
    expect(refine).toHaveBeenLastCalledWith([undefined, 1000])
  })
})
