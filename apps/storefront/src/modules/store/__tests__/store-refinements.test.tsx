import CategoryList from "@/modules/store/components/refinement-list/category-list"
import SearchInResults from "@/modules/store/components/refinement-list/search-in-results"
import SortProducts from "@/modules/store/components/refinement-list/sort-products"
import PriceRangeFacet from "@/modules/store/components/search/price-range-facet"
import SortSelect from "@/modules/store/components/search/sort-select"
import { HttpTypes } from "@medusajs/types"
import { fireEvent, render, screen } from "@testing-library/react"
import { useRange, useSortBy } from "react-instantsearch"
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
vi.mock("react-instantsearch", () => ({
  useRange: vi.fn(),
  useSortBy: vi.fn(),
}))
vi.mock("@/lib/search-client", () => ({
  PRODUCT_INDEX_NAME: "products",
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

  it("gives each thumb a unique id and a form field name", () => {
    render(
      <>
        {facet(1000)}
        {facet(1000)}
      </>
    )

    const minimums = screen.getAllByLabelText("Minimum price")
    const maximums = screen.getAllByLabelText("Maximum price")
    minimums.forEach((input) =>
      expect(input.getAttribute("name")).toBe("min_price")
    )
    maximums.forEach((input) =>
      expect(input.getAttribute("name")).toBe("max_price")
    )

    const ids = [...minimums, ...maximums].map((input) => input.id)
    ids.forEach((id) => expect(id).not.toBe(""))
    expect(new Set(ids).size).toBe(4)
  })

  it("refines with the bounds of the latest render when a thumb is released", () => {
    const { rerender } = render(facet(1000))

    release("Maximum price", 1000)
    expect(refine).toHaveBeenLastCalledWith([undefined, undefined])

    rerender(facet(2000))
    release("Maximum price", 1000)
    expect(refine).toHaveBeenLastCalledWith([undefined, 1000])
  })
})

describe("Sort by select", () => {
  const expectLabelledSelects = () => {
    const selects = screen.getAllByRole("combobox", { name: "Sort by:" })
    expect(selects).toHaveLength(2)
    selects.forEach((select) =>
      expect(select.getAttribute("name")).toBe("sortBy")
    )
    expect(selects[0].id).not.toBe("")
    expect(selects[0].id).not.toBe(selects[1].id)
    selects.forEach(expectOneLineLabel)
  }

  // jsdom does no layout, so check the classes that keep "Sort by:" on one
  // line in the narrow sidebar: the label does not wrap or shrink, and the
  // select box shrinks instead and ends its text with an ellipsis.
  const expectOneLineLabel = (select: HTMLElement) => {
    const label = screen
      .getAllByText("Sort by:")
      .find((element) => element.getAttribute("for") === select.id)
    expect(label?.classList).toContain("whitespace-nowrap")
    expect(label?.classList).toContain("shrink-0")
    expect(select.parentElement?.classList).toContain("min-w-0")
    expect(select.classList).toContain("text-ellipsis")
  }

  it("labels the search sort select with its visible text", () => {
    vi.mocked(useSortBy).mockReturnValue({
      currentRefinement: "products",
      options: [{ value: "products", label: "Relevance" }],
      refine: vi.fn(),
    } as unknown as ReturnType<typeof useSortBy>)

    render(
      <>
        <SortSelect currencyCode="eur" />
        <SortSelect currencyCode="eur" />
      </>
    )

    expectLabelledSelects()
  })

  it("labels the category sort select with its visible text", () => {
    render(
      <>
        <SortProducts sortBy="created_at" setQueryParams={vi.fn()} />
        <SortProducts sortBy="created_at" setQueryParams={vi.fn()} />
      </>
    )

    expectLabelledSelects()
  })
})

describe("SearchInResults", () => {
  it("names the list search field and gives it a unique id", () => {
    render(
      <>
        <SearchInResults listName="Laptops" />
        <SearchInResults listName="Laptops" />
      </>
    )

    const inputs = screen.getAllByRole("textbox", { name: "Search in Laptops" })
    expect(inputs).toHaveLength(2)
    inputs.forEach((input) => expect(input.getAttribute("name")).toBe("q"))
    expect(inputs[0].id).not.toBe("")
    expect(inputs[0].id).not.toBe(inputs[1].id)
  })
})
