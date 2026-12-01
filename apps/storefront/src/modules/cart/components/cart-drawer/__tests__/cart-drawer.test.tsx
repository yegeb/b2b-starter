import { useCart } from "@/lib/context/cart-context"
import CartDrawer from "@/modules/cart/components/cart-drawer"
import { B2BCart } from "@/types/global"
import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({ pathname: "/dk/store" }))

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useParams: () => ({ countryCode: "dk" }),
}))
vi.mock("@/lib/context/cart-context", () => ({ useCart: vi.fn() }))
vi.mock("@/modules/cart/templates/items", () => ({ default: () => null }))
vi.mock("@/modules/shipping/components/free-shipping-price-nudge", () => ({
  default: () => null,
}))

const cartWith = (quantity: number) =>
  ({
    id: "cart_1",
    currency_code: "eur",
    item_subtotal: 100 * quantity,
    items: quantity ? [{ id: "item_1", quantity, unit_price: 100 }] : [],
    promotions: [],
    approvals: [],
  } as unknown as B2BCart)

const drawer = (cart: B2BCart | null) => {
  vi.mocked(useCart).mockReturnValue({ cart } as ReturnType<typeof useCart>)
  return <CartDrawer customer={null} freeShippingPrices={[]} />
}

const isOpen = () => screen.queryByRole("dialog") !== null

describe("CartDrawer", () => {
  beforeEach(() => {
    vi.useFakeTimers()
    navigation.pathname = "/dk/store"
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it("opens when the item count changes and closes 5 seconds later", () => {
    const { rerender } = render(drawer(cartWith(1)))
    expect(isOpen()).toBe(false)

    rerender(drawer(cartWith(2)))
    expect(isOpen()).toBe(true)

    act(() => vi.advanceTimersByTime(4900))
    expect(isOpen()).toBe(true)
    act(() => vi.advanceTimersByTime(100))
    expect(isOpen()).toBe(false)
  })

  it("stays open after the pointer enters the drawer", () => {
    const { rerender } = render(drawer(cartWith(1)))
    rerender(drawer(cartWith(2)))

    fireEvent.mouseEnter(screen.getByRole("dialog"))
    act(() => vi.advanceTimersByTime(10_000))

    expect(isOpen()).toBe(true)
  })

  it("restarts the 5 seconds when the drawer opens by itself again", () => {
    const { rerender } = render(drawer(cartWith(1)))
    rerender(drawer(cartWith(2)))
    act(() => vi.advanceTimersByTime(5000))
    expect(isOpen()).toBe(false)

    rerender(drawer(cartWith(3)))
    act(() => vi.advanceTimersByTime(4900))
    expect(isOpen()).toBe(true)
    act(() => vi.advanceTimersByTime(100))
    expect(isOpen()).toBe(false)
  })

  it("closes when the shopper navigates to another page", () => {
    const { rerender } = render(drawer(cartWith(1)))
    rerender(drawer(cartWith(2)))
    expect(isOpen()).toBe(true)

    navigation.pathname = "/dk/store/laptops"
    rerender(drawer(cartWith(2)))

    expect(isOpen()).toBe(false)
  })

  it.each(["/dk/cart", "/dk/account"])("does not open on %s", (pathname) => {
    navigation.pathname = pathname
    const { rerender } = render(drawer(cartWith(1)))

    rerender(drawer(cartWith(2)))

    expect(isOpen()).toBe(false)
  })
})
