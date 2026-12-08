// Scenario of the shared catalog cache (#317). The storefront build check
// (scripts/check-storefront-build.mjs) runs it against a started API and
// storefront:
//
//   1. Creates a product with one variant at a base price, two companies, each
//      in its own customer group with a price list for that group, and one
//      buyer in each company.
//   2. Isolation: interleaved search page views of a visitor who is not signed
//      in and of the two buyers. Each must always see its own price, also when
//      the view comes from the cache.
//   3. Requests: a repeated view of the visitor and of a buyer sends no catalog
//      request to the API (categories, collections, products, regions).
//   4. Freshness: a price list price change, a base price change and the
//      removal of a company from its customer group. The new price must be on
//      the page within the freshness limit, through the backend's revalidation
//      of the storefront, not the 60 s expiry.
//
// The helpers that read pages and prices are pure, so tests can run them
// without an API or a storefront.

/** The prices of the product cards of a storefront page, in page order. */
export function pagePrices(html) {
  return [...html.matchAll(/data-testid="price"[^>]*>([^<]+)</g)].map((match) =>
    match[1].trim()
  )
}

/** The price of the product of a product page, from its `product:price:amount` meta tag. */
export function productPagePrice(html) {
  const match = html.match(/<meta property="product:price:amount" content="([^"]+)"/)
  return match ? euro(Number(match[1])) : null
}

/** Formats an amount as the storefront does for EUR in the `dk` region. */
export function euro(amount) {
  return `€${amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

/** Catalog routes, whose requests the cache must remove from repeated views. */
export const CATALOG_ROUTES = [
  /^GET \/store\/products(\/|$)/,
  /^GET \/store\/product-categories(\/|$)/,
  /^GET \/store\/collections(\/|$)/,
  /^GET \/store\/regions(\/|$)/,
  /^GET \/store\/product-options(\/|$)/,
]

export function catalogRequests(routes) {
  return routes.filter((route) => CATALOG_ROUTES.some((pattern) => pattern.test(route)))
}

const delay = (ms) => new Promise((done) => setTimeout(done, ms))

/**
 * Runs the scenario. `proxy` counts the requests from the storefront to the
 * API: `reset()` clears them and `routes()` returns `METHOD /path` of each.
 * `log` receives progress lines. Returns the observations and throws on the
 * first failed expectation.
 */
export async function runCatalogCacheScenario({
  apiUrl,
  siteUrl,
  publishableKey,
  adminToken,
  country,
  proxy,
  freshnessLimitMs = 15_000,
  log = () => {},
}) {
  const runId = Math.random().toString(16).slice(2, 10)
  const observations = { runId, views: [], requests: {}, freshness: {} }

  async function api(method, path, { body, token, store = false } = {}) {
    const response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        ...(store ? { "x-publishable-api-key": publishableKey } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`${method} ${path} answered HTTP ${response.status}: ${text.slice(0, 300)}`)
    }
    return text ? JSON.parse(text) : {}
  }
  const admin = (method, path, body) => api(method, path, { body, token: adminToken })

  // The product, in the sales channel of the publishable key.
  const {
    api_keys: [key],
  } = await admin("GET", `/admin/api-keys?type=publishable&fields=id,token,*sales_channels&limit=100`)
  const salesChannelId = key?.sales_channels?.[0]?.id
  if (!salesChannelId) throw new Error("The publishable key has no sales channel.")
  const title = `Cachecheck${runId} Device`
  const term = `Cachecheck${runId}`
  const basePrice = 100
  const { product } = await admin("POST", "/admin/products", {
    title,
    status: "published",
    options: [{ title: "Size", values: ["One"] }],
    sales_channels: [{ id: salesChannelId }],
    variants: [
      {
        title: "One",
        options: { Size: "One" },
        manage_inventory: false,
        prices: [{ currency_code: "eur", amount: basePrice }],
      },
    ],
  })
  const variantId = product.variants[0].id
  log(`created product ${product.handle}`)

  // Two companies, each in its own customer group with its own price list.
  const companies = {}
  for (const [name, price] of [
    ["a", 80],
    ["b", 60],
  ]) {
    const { customer_group: group } = await admin("POST", "/admin/customer-groups", {
      name: `Cachecheck ${runId} group ${name}`,
    })
    const {
      companies: [company],
    } = await admin("POST", "/admin/companies", {
      name: `Cachecheck ${runId} company ${name}`,
      email: `company-${name}-${runId}@example.test`,
      currency_code: "eur",
    })
    await admin("POST", `/admin/companies/${company.id}/customer-group`, { group_id: group.id })
    const { price_list: priceList } = await admin("POST", "/admin/price-lists", {
      title: `Cachecheck ${runId} prices ${name}`,
      description: "Shared catalog cache check",
      type: "override",
      status: "active",
      rules: { "customer.groups.id": [group.id] },
      prices: [{ variant_id: variantId, currency_code: "eur", amount: price }],
    })

    const email = `buyer-${name}-${runId}@example.test`
    const password = `pw-${runId}-${name}-catalog-cache`
    const { token: registration } = await api("POST", "/auth/customer/emailpass/register", {
      body: { email, password },
    })
    const { customer } = await api("POST", "/store/customers", {
      body: { email, first_name: "Buyer", last_name: name.toUpperCase() },
      token: registration,
      store: true,
    })
    await admin("POST", `/admin/companies/${company.id}/employees`, {
      customer_id: customer.id,
      is_admin: true,
    })
    const { token } = await api("POST", "/auth/customer/emailpass", { body: { email, password } })

    companies[name] = { group, company, priceList, price, token }
  }
  log("created companies a and b with their price lists and buyers")

  const viewers = {
    visitor: {},
    "buyer a": { _medusa_jwt: companies.a.token },
    "buyer b": { _medusa_jwt: companies.b.token },
  }
  const searchPath = `/${country}/search?q=${encodeURIComponent(term)}`
  const productPath = `/${country}/products/${product.handle}`

  async function view(viewer, path = searchPath) {
    const cookie = Object.entries(viewers[viewer])
      .map(([name, value]) => `${name}=${value}`)
      .join("; ")
    const response = await fetch(`${siteUrl}${path}`, {
      headers: { accept: "text/html", ...(cookie ? { cookie } : {}) },
    })
    const html = await response.text()
    if (response.status !== 200) {
      throw new Error(`${viewer} got HTTP ${response.status} for ${path}.`)
    }
    // A product page shows its own price in a meta tag, and the product cards
    // of related products. The search page shows one card per result.
    return path === productPath ? [productPagePrice(html)] : pagePrices(html)
  }

  async function expectPrice(viewer, amount, path = searchPath) {
    const prices = await view(viewer, path)
    observations.views.push({ viewer, path, prices, expected: euro(amount) })
    if (prices.length !== 1 || prices[0] !== euro(amount)) {
      throw new Error(
        `${viewer} saw ${JSON.stringify(prices)} on ${path}, expected exactly ${euro(amount)}.`
      )
    }
  }

  // Waits until the viewer sees the amount, and returns the time it took.
  async function waitForPrice(viewer, amount, path = searchPath) {
    const started = Date.now()
    let last = []
    while (Date.now() - started < freshnessLimitMs) {
      last = await view(viewer, path)
      if (last.length === 1 && last[0] === euro(amount)) return Date.now() - started
      await delay(250)
    }
    throw new Error(
      `${viewer} still saw ${JSON.stringify(last)} on ${path} ${freshnessLimitMs} ms after the change, expected ${euro(amount)}.`
    )
  }

  // 2. Isolation, interleaved so that every viewer also reads from the cache.
  const prices = { visitor: basePrice, "buyer a": companies.a.price, "buyer b": companies.b.price }
  for (let round = 0; round < 3; round++) {
    for (const viewer of ["visitor", "buyer a", "buyer b", "buyer a", "visitor", "buyer b"]) {
      await expectPrice(viewer, prices[viewer])
    }
  }
  log("isolation: every viewer saw its own price in 18 interleaved views")

  // 3. Requests of repeated views.
  if (proxy) {
    for (const viewer of Object.keys(viewers)) {
      await view(viewer)
      await proxy.reset()
      await view(viewer)
      await delay(300)
      const routes = await proxy.routes()
      observations.requests[viewer] = routes
      const catalog = catalogRequests(routes)
      if (catalog.length) {
        throw new Error(`A repeated search page view of ${viewer} sent catalog requests: ${catalog.join(", ")}.`)
      }
    }
    log(`requests of repeated views: ${JSON.stringify(observations.requests)}`)
  }

  // 4. Freshness. Each change is checked for every viewer.
  const { price_list: listA } = await admin("GET", `/admin/price-lists/${companies.a.priceList.id}?fields=id,*prices`)
  await admin("POST", `/admin/price-lists/${listA.id}/prices/batch`, {
    update: [{ id: listA.prices[0].id, variant_id: variantId, currency_code: "eur", amount: 70 }],
  })
  prices["buyer a"] = 70
  observations.freshness.priceListPrice = await waitForPrice("buyer a", 70)
  await expectPrice("buyer b", prices["buyer b"])
  await expectPrice("visitor", prices.visitor)
  log(`price list price change visible after ${observations.freshness.priceListPrice} ms`)

  // The product page is a page that Next.js keeps; it shows the base price.
  await expectPrice("visitor", basePrice, productPath)
  await admin("POST", `/admin/products/${product.id}/variants/${variantId}`, {
    prices: [{ currency_code: "eur", amount: 110 }],
  })
  prices.visitor = 110
  observations.freshness.basePrice = await waitForPrice("visitor", 110)
  observations.freshness.basePriceProductPage = await waitForPrice("visitor", 110, productPath)
  await expectPrice("buyer a", prices["buyer a"])
  await expectPrice("buyer b", prices["buyer b"])
  log(
    `base price change visible after ${observations.freshness.basePrice} ms on the search page ` +
      `and ${observations.freshness.basePriceProductPage} ms on the product page`
  )

  // A company that leaves its customer group loses its prices at once.
  await admin(
    "DELETE",
    `/admin/companies/${companies.b.company.id}/customer-group/${companies.b.group.id}`
  )
  prices["buyer b"] = prices.visitor
  observations.freshness.groupRemoval = await waitForPrice("buyer b", prices["buyer b"])
  await expectPrice("buyer a", prices["buyer a"])
  await expectPrice("visitor", prices.visitor)
  log(`customer group removal visible after ${observations.freshness.groupRemoval} ms`)

  return observations
}
