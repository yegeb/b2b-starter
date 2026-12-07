import { sdk } from "@/lib/config"
import {
  getCatalogStore,
  readCatalog,
  stableStringify,
} from "@/lib/data/catalog-cache"
import { getAuthHeaders } from "@/lib/data/cookies"
import { FetchError } from "@medusajs/js-sdk"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/config", () => ({
  MEDUSA_BACKEND_URL: "http://api.test",
  sdk: { client: { fetch: vi.fn() } },
}))
vi.mock("@/lib/data/cookies", () => ({ getAuthHeaders: vi.fn() }))

// Buyers by token. The groups decide the price, as the Store API's pricing
// context does: company A's price list for group A, company B's for group B.
const groupsByToken: Record<string, string[] | "busy"> = {
  "buyer-a1": ["cusgroup_a"],
  "buyer-a2": ["cusgroup_a"],
  "buyer-b": ["cusgroup_b"],
  "no-group": [],
  unavailable: "busy",
}
const priceForGroups = (groups: string[]) =>
  groups.includes("cusgroup_a") ? 80 : groups.includes("cusgroup_b") ? 60 : 100

type Init = {
  headers?: Record<string, string>
  query?: Record<string, unknown>
}

const tokenOf = (init: Init) =>
  init.headers?.authorization?.replace("Bearer ", "")

function api(path: string, init: Init) {
  const token = tokenOf(init)
  const groups = token === undefined ? [] : groupsByToken[token]

  if (path === "/store/customers/me") {
    if (token === undefined || groups === undefined) {
      return Promise.reject(new FetchError("Unauthorized", "Unauthorized", 401))
    }
    if (groups === "busy") {
      return Promise.reject(
        new FetchError("The server is busy", "Service Unavailable", 503)
      )
    }
    return Promise.resolve({
      customer: { groups: groups.map((id) => ({ id })) },
    })
  }
  if (path === "/store/products") {
    const price =
      groups === undefined || groups === "busy" ? 100 : priceForGroups(groups)
    return Promise.resolve({ products: [{ id: "prod_1", price }] })
  }
  return Promise.resolve({ product_categories: [{ id: "pcat_1" }] })
}

const fetchMock = vi.mocked(sdk.client.fetch) as unknown as ReturnType<
  typeof vi.fn
>

const signIn = (token?: string) =>
  vi
    .mocked(getAuthHeaders)
    .mockResolvedValue(token ? { authorization: `Bearer ${token}` } : {})

const productPrice = async () =>
  (
    await readCatalog<{ products: { price: number }[] }>(
      "/store/products",
      { region_id: "reg_1", fields: "*variants.calculated_price" },
      { priced: true }
    )
  ).products[0].price

const calls = (path: string) =>
  fetchMock.mock.calls.filter(([called]) => called === path) as [string, Init][]

beforeEach(() => {
  getCatalogStore().invalidate()
  fetchMock.mockImplementation(api)
})

describe("readCatalog", () => {
  it("serves visitors from one shared entry without a token", async () => {
    signIn()

    expect(await productPrice()).toBe(100)
    expect(await productPrice()).toBe(100)

    expect(calls("/store/products")).toHaveLength(1)
    expect(tokenOf(calls("/store/products")[0][1])).toBeUndefined()
    expect(calls("/store/customers/me")).toHaveLength(0)
  })

  it("gives buyers of two companies their own prices, also from the cache", async () => {
    for (const [token, price] of [
      ["buyer-a1", 80],
      ["buyer-b", 60],
      [undefined, 100],
      ["buyer-a1", 80],
      ["buyer-b", 60],
      [undefined, 100],
    ] as const) {
      signIn(token)
      expect(await productPrice()).toBe(price)
    }

    // One API read per price scope: group A, group B and visitors.
    expect(calls("/store/products")).toHaveLength(3)
  })

  it("shares an entry between buyers of the same customer groups", async () => {
    signIn("buyer-a1")
    expect(await productPrice()).toBe(80)
    signIn("buyer-a2")
    expect(await productPrice()).toBe(80)

    expect(calls("/store/products")).toHaveLength(1)
  })

  it("prices a customer in no group as a visitor, from the visitor entry", async () => {
    signIn()
    await productPrice()
    signIn("no-group")

    expect(await productPrice()).toBe(100)
    expect(calls("/store/products")).toHaveLength(1)
  })

  it("treats a token that the API refuses as a visitor", async () => {
    signIn("expired")

    expect(await productPrice()).toBe(100)
    expect(tokenOf(calls("/store/products")[0][1])).toBeUndefined()
  })

  it("reads with the buyer's token and without the cache when the groups are unknown", async () => {
    signIn("unavailable")

    await productPrice()
    await productPrice()

    const reads = calls("/store/products")
    expect(reads).toHaveLength(2)
    expect(reads.every(([, init]) => tokenOf(init) === "unavailable")).toBe(
      true
    )
    expect(getCatalogStore().size.entries).toBe(0)
  })

  it("does not store prices read while the buyer moved to other groups", async () => {
    signIn("buyer-a1")
    // The buyer leaves group A between the scope read and the product read.
    let scopeReads = 0
    fetchMock.mockImplementation((path: string, init: Init) => {
      if (path === "/store/customers/me" && ++scopeReads > 1) {
        return Promise.resolve({ customer: { groups: [{ id: "cusgroup_b" }] } })
      }
      if (path === "/store/products") {
        return Promise.resolve({ products: [{ id: "prod_1", price: 60 }] })
      }
      return api(path, init)
    })

    expect(await productPrice()).toBe(60)
    expect(getCatalogStore().size.entries).toBe(0)
  })

  it("never sends the customer's token for reads without prices", async () => {
    signIn("buyer-a1")

    await readCatalog(
      "/store/product-categories",
      { limit: 100 },
      { priced: false }
    )
    signIn("buyer-b")
    await readCatalog(
      "/store/product-categories",
      { limit: 100 },
      { priced: false }
    )

    const reads = calls("/store/product-categories")
    expect(reads).toHaveLength(1)
    expect(tokenOf(reads[0][1])).toBeUndefined()
    expect(calls("/store/customers/me")).toHaveLength(0)
  })

  it("reads the API again after the store is invalidated", async () => {
    signIn()
    await productPrice()
    getCatalogStore().invalidate()
    await productPrice()

    expect(calls("/store/products")).toHaveLength(2)
  })
})

describe("stableStringify", () => {
  it("gives the same key for the same query in another order", () => {
    expect(stableStringify({ b: [2, 1], a: { d: 1, c: undefined } })).toBe(
      stableStringify({ a: { d: 1 }, b: [2, 1] })
    )
    expect(stableStringify({ id: ["a", "b"] })).not.toBe(
      stableStringify({ id: ["b", "a"] })
    )
  })
})
