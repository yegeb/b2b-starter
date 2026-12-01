import { SessionProvider, useSession } from "@/lib/context/session-context"
import { retrieveSession, StorefrontSession } from "@/lib/data/session"
import { B2BCart } from "@/types/global"
import { render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const navigation = vi.hoisted(() => ({ pathname: "/dk" }))

vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
}))
vi.mock("@/lib/data/session", () => ({ retrieveSession: vi.fn() }))

const session = (cartId: string | null) =>
  ({
    customer: null,
    cart: cartId ? ({ id: cartId } as B2BCart) : null,
    freeShippingPrices: [],
  } as StorefrontSession)

const CartId = () => <p>{useSession().cart?.id ?? "no cart"}</p>

const provider = (serverSession: StorefrontSession) => (
  <SessionProvider session={serverSession}>
    <CartId />
  </SessionProvider>
)

describe("SessionProvider", () => {
  beforeEach(() => {
    navigation.pathname = "/dk"
  })

  it("loads the session in the browser after each navigation without one", async () => {
    vi.mocked(retrieveSession).mockResolvedValue(session("cart_1"))
    const empty = session(null)
    const { rerender } = render(provider(empty))

    await waitFor(() => expect(screen.getByText("cart_1")).toBeTruthy())

    vi.mocked(retrieveSession).mockResolvedValue(session("cart_2"))
    navigation.pathname = "/dk/store"
    rerender(provider(empty))

    await waitFor(() => expect(screen.getByText("cart_2")).toBeTruthy())
    expect(retrieveSession).toHaveBeenCalledTimes(2)
  })

  it("uses a server session without loading one in the browser", () => {
    render(provider(session("cart_server")))

    expect(screen.getByText("cart_server")).toBeTruthy()
    expect(retrieveSession).not.toHaveBeenCalled()
  })

  it("keeps the empty session when the browser load fails", async () => {
    vi.mocked(retrieveSession).mockRejectedValue(new Error("Offline"))
    render(provider(session(null)))

    await waitFor(() => expect(retrieveSession).toHaveBeenCalled())
    expect(screen.getByText("no cart")).toBeTruthy()
  })
})
