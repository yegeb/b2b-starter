import http from "node:http"
import net from "node:net"
import {
  createRevalidationScheduler,
  postRevalidation,
  revalidateStorefrontCatalog,
  STOREFRONT_CATALOG_EVENTS,
  storefrontRevalidationConfig,
} from "../storefront-revalidation"
import { PRODUCT_EVENTS } from "../../search/product-events"

const SECRET = "a-long-random-revalidation-secret"

describe("storefrontRevalidationConfig", () => {
  it("is off without the URL or the secret", () => {
    expect(storefrontRevalidationConfig({})).toBeNull()
    expect(
      storefrontRevalidationConfig({ STOREFRONT_REVALIDATE_URL: "http://storefront:8000/api/revalidate" })
    ).toBeNull()
    expect(storefrontRevalidationConfig({ STOREFRONT_REVALIDATE_SECRET: SECRET })).toBeNull()
  })

  it("reads the URL and the secret", () => {
    const config = storefrontRevalidationConfig({
      STOREFRONT_REVALIDATE_URL: " http://storefront-pods.b2b.svc.cluster.local:8000/api/revalidate ",
      STOREFRONT_REVALIDATE_SECRET: ` ${SECRET}\n`,
    })

    expect(config?.url.hostname).toBe("storefront-pods.b2b.svc.cluster.local")
    expect(config?.url.port).toBe("8000")
    expect(config?.secret).toBe(SECRET)
  })

  it("refuses a URL that is not http", () => {
    expect(() =>
      storefrontRevalidationConfig({
        STOREFRONT_REVALIDATE_URL: "https://shop.example/api/revalidate",
        STOREFRONT_REVALIDATE_SECRET: SECRET,
      })
    ).toThrow("must be an http:// URL")
  })
})

describe("STOREFRONT_CATALOG_EVENTS", () => {
  it("covers every product and price event of the search index", () => {
    expect(STOREFRONT_CATALOG_EVENTS).toEqual(expect.arrayContaining(PRODUCT_EVENTS))
    expect(STOREFRONT_CATALOG_EVENTS).toEqual(
      expect.arrayContaining([
        "product-collection.created",
        "product-collection.updated",
        "product-collection.deleted",
        "product-category.created",
        "region.updated",
      ])
    )
  })
})

describe("revalidateStorefrontCatalog", () => {
  const servers: http.Server[] = []

  afterEach(async () => {
    await Promise.all(
      servers.splice(0).map(
        (server) => new Promise<void>((resolve) => server.close(() => resolve()))
      )
    )
  })

  function listen(handler: http.RequestListener): Promise<number> {
    const server = http.createServer(handler)
    servers.push(server)
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port))
    })
  }

  it("sends one request with the secret to each address of the host", async () => {
    const config = storefrontRevalidationConfig({
      STOREFRONT_REVALIDATE_URL: "http://storefront-pods:8000/api/revalidate",
      STOREFRONT_REVALIDATE_SECRET: SECRET,
    })!
    const sent: string[] = []

    const results = await revalidateStorefrontCatalog(
      config,
      async (host) => {
        expect(host).toBe("storefront-pods")
        return ["10.0.0.1", "10.0.0.2", "10.0.0.1"]
      },
      async (address) => {
        sent.push(address)
        return { address, status: 200 }
      }
    )

    expect(sent).toEqual(["10.0.0.1", "10.0.0.2"])
    expect(results.map((result) => result.status)).toEqual([200, 200])
  })

  it("posts to the route with the bearer secret and the original host", async () => {
    const received: http.IncomingHttpHeaders[] = []
    const port = await listen((req, res) => {
      received.push({ ...req.headers, method: req.method, path: req.url })
      res.writeHead(200, { "content-type": "application/json" })
      res.end(JSON.stringify({ revalidated: true }))
    })
    const config = storefrontRevalidationConfig({
      STOREFRONT_REVALIDATE_URL: `http://storefront-pods:${port}/api/revalidate`,
      STOREFRONT_REVALIDATE_SECRET: SECRET,
    })!

    const result = await postRevalidation("127.0.0.1", config)

    expect(result).toEqual({ address: "127.0.0.1", status: 200 })
    expect(received).toEqual([
      expect.objectContaining({
        method: "POST",
        path: "/api/revalidate",
        host: `storefront-pods:${port}`,
        authorization: `Bearer ${SECRET}`,
      }),
    ])
  })

  it("reports a pod that does not answer", async () => {
    const port = await listen(() => {})
    servers[0].close()
    const config = storefrontRevalidationConfig({
      STOREFRONT_REVALIDATE_URL: `http://storefront-pods:${port}/api/revalidate`,
      STOREFRONT_REVALIDATE_SECRET: SECRET,
    })!

    const result = await postRevalidation("127.0.0.1", config)

    expect(result.status).toBeNull()
    expect(result.error).toBeTruthy()
  })
})

describe("createRevalidationScheduler", () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it("sends once for a burst of events", async () => {
    const send = jest.fn(async () => {})
    const scheduler = createRevalidationScheduler(send, 500)

    scheduler.schedule()
    scheduler.schedule()
    jest.advanceTimersByTime(400)
    scheduler.schedule()
    expect(send).not.toHaveBeenCalled()

    jest.advanceTimersByTime(100)
    expect(send).toHaveBeenCalledTimes(1)
    expect(scheduler.pending).toBe(false)
  })

  it("sends again for an event after the burst", async () => {
    const send = jest.fn(async () => {})
    const scheduler = createRevalidationScheduler(send, 500)

    scheduler.schedule()
    jest.advanceTimersByTime(500)
    scheduler.schedule()
    jest.advanceTimersByTime(500)

    expect(send).toHaveBeenCalledTimes(2)
  })
})
