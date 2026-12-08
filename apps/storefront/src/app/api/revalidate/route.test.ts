import { POST } from "@/app/api/revalidate/route"
import { getCatalogStore } from "@/lib/data/catalog-cache"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { revalidatePath } from "next/cache"
import { NextRequest } from "next/server"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/config", () => ({
  MEDUSA_BACKEND_URL: "http://api.test",
  sdk: { client: { fetch: vi.fn() } },
}))
vi.mock("@/lib/data/cookies", () => ({
  getAuthHeaders: vi.fn(async () => ({})),
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

const SECRET = "a-long-random-revalidation-secret"

const post = (authorization?: string) =>
  POST(
    new NextRequest("http://storefront.test/api/revalidate", {
      method: "POST",
      headers: authorization ? { authorization } : {},
    })
  )

const fillStore = () =>
  getCatalogStore().read("key", async () => ({ cached: true }))

beforeEach(async () => {
  getCatalogStore().invalidate()
  await fillStore()
  vi.stubEnv("REVALIDATE_SECRET", SECRET)
  vi.stubEnv("REVALIDATE_SECRET_FILE", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("POST /api/revalidate", () => {
  it("empties the catalog cache and expires the pages with the right secret", async () => {
    const response = await post(`Bearer ${SECRET}`)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ revalidated: true, dropped: 1 })
    expect(getCatalogStore().size.entries).toBe(0)
    expect(revalidatePath).toHaveBeenCalledWith("/", "layout")
  })

  it.each([
    ["no header", undefined],
    ["a wrong secret", "Bearer not-the-secret"],
    ["the secret without the scheme", SECRET],
    ["an empty bearer token", "Bearer "],
  ])("refuses %s", async (_, authorization) => {
    const response = await post(authorization)

    expect(response.status).toBe(401)
    expect(getCatalogStore().size.entries).toBe(1)
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it("does not exist without a configured secret", async () => {
    vi.stubEnv("REVALIDATE_SECRET", "")

    const response = await post("Bearer ")

    expect(response.status).toBe(404)
    expect(getCatalogStore().size.entries).toBe(1)
  })

  it("reads the secret from REVALIDATE_SECRET_FILE", async () => {
    const dir = await mkdtemp(join(tmpdir(), "revalidate-secret-"))
    try {
      const file = join(dir, "revalidate-secret")
      await writeFile(file, "secret-from-the-file\n")
      vi.stubEnv("REVALIDATE_SECRET_FILE", file)

      expect((await post(`Bearer ${SECRET}`)).status).toBe(401)
      expect((await post("Bearer secret-from-the-file")).status).toBe(200)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("does not exist when the secret file is missing", async () => {
    vi.stubEnv("REVALIDATE_SECRET_FILE", "/nonexistent/revalidate-secret")

    expect((await post(`Bearer ${SECRET}`)).status).toBe(404)
  })
})
