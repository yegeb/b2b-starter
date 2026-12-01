import MegaMenu from "@/modules/layout/components/mega-menu/mega-menu"
import Search from "@/modules/layout/components/search"
import { HttpTypes } from "@medusajs/types"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({ pathname: "/dk/store" }))

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useParams: () => ({ countryCode: "dk" }),
}))
vi.mock("@/lib/search-client", () => ({
  PRODUCT_INDEX_NAME: "product",
  searchClient: {},
}))
vi.mock("react-instantsearch", () => ({
  InstantSearch: ({ children }: { children: React.ReactNode }) => children,
  Configure: () => null,
}))
vi.mock("@/modules/layout/components/search/panel", () => ({
  default: () => <p>Search panel</p>,
}))

const categories = [
  { id: "cat_laptops", name: "Laptops", handle: "laptops" },
  { id: "cat_gaming", name: "Gaming", handle: "gaming" },
  {
    id: "cat_ultrabooks",
    name: "Ultrabooks",
    handle: "ultrabooks",
    parent_category_id: "cat_laptops",
  },
] as HttpTypes.StoreProductCategory[]

beforeEach(() => {
  vi.useFakeTimers()
  navigation.pathname = "/dk/store"
})

afterEach(() => {
  vi.useRealTimers()
})

describe("MegaMenu", () => {
  const menu = () => screen.getByText("Products").parentElement!
  const isOpen = () => screen.queryByText("Laptops") !== null

  it("closes 300 ms after the pointer leaves", () => {
    render(<MegaMenu categories={categories} />)
    fireEvent.mouseEnter(menu())
    expect(isOpen()).toBe(true)

    fireEvent.mouseLeave(menu())
    act(() => vi.advanceTimersByTime(299))
    expect(isOpen()).toBe(true)
    act(() => vi.advanceTimersByTime(1))
    expect(isOpen()).toBe(false)
  })

  it("stays open when the pointer comes back before the delay ends", () => {
    render(<MegaMenu categories={categories} />)
    fireEvent.mouseEnter(menu())
    fireEvent.mouseLeave(menu())
    act(() => vi.advanceTimersByTime(200))
    fireEvent.mouseEnter(menu())
    act(() => vi.advanceTimersByTime(1000))

    expect(isOpen()).toBe(true)
  })

  it("shows the subcategories of the category hovered for 200 ms", () => {
    render(<MegaMenu categories={categories} />)
    fireEvent.mouseEnter(menu())

    fireEvent.mouseEnter(screen.getByText("Laptops"))
    act(() => vi.advanceTimersByTime(199))
    expect(screen.queryByText("Ultrabooks")).toBeNull()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText("Ultrabooks")).toBeTruthy()
  })

  it("ignores a category that the pointer left before 200 ms", () => {
    render(<MegaMenu categories={categories} />)
    fireEvent.mouseEnter(menu())

    fireEvent.mouseEnter(screen.getByText("Laptops"))
    act(() => vi.advanceTimersByTime(100))
    fireEvent.mouseLeave(screen.getByText("Laptops"))
    act(() => vi.advanceTimersByTime(1000))

    expect(screen.queryByText("Ultrabooks")).toBeNull()
  })

  it("closes when a link navigates", () => {
    const { rerender } = render(<MegaMenu categories={categories} />)
    fireEvent.mouseEnter(menu())

    navigation.pathname = "/dk/categories/laptops"
    rerender(<MegaMenu categories={categories} />)

    expect(isOpen()).toBe(false)
  })
})

describe("Search", () => {
  it("closes the panel when a hit navigates", () => {
    const { rerender } = render(<Search currencyCode="eur" />)
    fireEvent.click(screen.getByTestId("nav-search-button"))
    expect(screen.getByText("Search panel")).toBeTruthy()

    navigation.pathname = "/dk/products/laptop"
    rerender(<Search currencyCode="eur" />)

    expect(screen.queryByText("Search panel")).toBeNull()
  })
})
