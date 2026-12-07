import { CatalogStore } from "@/lib/util/catalog-store"
import { describe, expect, it, vi } from "vitest"

const makeStore = (overrides: { maxBytes?: number } = {}) => {
  let now = 0
  const store = new CatalogStore({
    maxBytes: overrides.maxBytes ?? 1_000_000,
    freshMs: 60_000,
    maxStaleMs: 600_000,
    now: () => now,
  })
  return {
    store,
    advance: (ms: number) => {
      now += ms
    },
  }
}

const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}

describe("CatalogStore", () => {
  it("loads a key once and returns a new copy on each read", async () => {
    const { store } = makeStore()
    const load = vi.fn(async () => ({ products: [{ id: "p1" }] }))

    const first = await store.read("k", load)
    first.products.push({ id: "changed by a caller" })
    const second = await store.read("k", load)

    expect(load).toHaveBeenCalledTimes(1)
    expect(second).toEqual({ products: [{ id: "p1" }] })
  })

  it("shares one load between concurrent misses of a key", async () => {
    const { store } = makeStore()
    const pending = deferred<{ value: number }>()
    const load = vi.fn(() => pending.promise)

    const reads = [
      store.read("k", load),
      store.read("k", load),
      store.read("k", load),
    ]
    pending.resolve({ value: 1 })

    expect(await Promise.all(reads)).toEqual([
      { value: 1 },
      { value: 1 },
      { value: 1 },
    ])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it("keeps keys apart", async () => {
    const { store } = makeStore()

    await store.read("a", async () => "for a")
    expect(await store.read("b", async () => "for b")).toBe("for b")
    expect(await store.read("a", async () => "again")).toBe("for a")
  })

  it("waits for one load that replaces an expired entry", async () => {
    const { store, advance } = makeStore()
    await store.read("k", async () => "old")
    advance(61_000)

    const refresh = deferred<string>()
    const load = vi.fn(() => refresh.promise)
    const reads = [store.read("k", load), store.read("k", load)]
    refresh.resolve("new")

    // A page that Next.js regenerates and keeps must not get the old entry.
    expect(await Promise.all(reads)).toEqual(["new", "new"])
    expect(load).toHaveBeenCalledTimes(1)
    expect(await store.read("k", load)).toBe("new")
  })

  it("returns the expired entry when the load that replaces it fails", async () => {
    const { store, advance } = makeStore()
    await store.read("k", async () => "old")
    advance(61_000)

    expect(
      await store.read("k", async () => Promise.reject(new Error("busy")))
    ).toBe("old")
    expect(
      await store.read("k", async () => Promise.reject(new Error("busy")))
    ).toBe("old")
    expect(await store.read("k", async () => "new")).toBe("new")
  })

  it("loads again when the entry is older than the stale limit", async () => {
    const { store, advance } = makeStore()
    await store.read("k", async () => "old")
    advance(60_000 + 600_000)

    expect(await store.read("k", async () => "new")).toBe("new")
  })

  it("does not keep a failed load", async () => {
    const { store } = makeStore()

    await expect(
      store.read("k", async () => Promise.reject(new Error("busy")))
    ).rejects.toThrow("busy")
    expect(await store.read("k", async () => "ok")).toBe("ok")
  })

  it("drops every entry on invalidate", async () => {
    const { store } = makeStore()
    await store.read("a", async () => "old a")
    await store.read("b", async () => "old b")

    store.invalidate()

    expect(store.size).toEqual({ entries: 0, bytes: 0 })
    expect(await store.read("a", async () => "new a")).toBe("new a")
  })

  it("does not store a load that started before invalidate", async () => {
    const { store } = makeStore()
    const before = deferred<string>()
    const read = store.read("k", () => before.promise)

    store.invalidate()
    const after = store.read("k", async () => "after the change")
    before.resolve("before the change")

    expect(await read).toBe("before the change")
    expect(await after).toBe("after the change")
    expect(await store.read("k", async () => "unused")).toBe("after the change")
  })

  it("drops the least recently used entries above the size limit", async () => {
    // Each stored body is 12 bytes: the JSON of a 10-character string.
    const { store } = makeStore({ maxBytes: 48 })
    for (const key of ["a", "b", "c", "d"]) {
      await store.read(key, async () => key.repeat(10))
    }
    // Reading "a" makes "b" the least recently used entry.
    await store.read("a", async () => "unused")
    await store.read("e", async () => "e".repeat(10))

    expect(store.size).toEqual({ entries: 4, bytes: 48 })
    expect(await store.read("a", async () => "reloaded")).toBe("a".repeat(10))
    expect(await store.read("b", async () => "reloaded")).toBe("reloaded")
  })

  it("does not store a body larger than a quarter of the limit", async () => {
    const { store } = makeStore({ maxBytes: 40 })

    expect(await store.read("big", async () => "x".repeat(20))).toBe(
      "x".repeat(20)
    )
    expect(store.size.entries).toBe(0)
  })
})
