// Unit tests for the page helpers of the shared catalog cache scenario.
// They need no API or storefront. Run with: node --test tests/catalog-cache-scenario.test.mjs

import assert from "node:assert/strict"
import { test } from "node:test"
import {
  catalogRequests,
  euro,
  pagePrices,
  productPagePrice,
} from "../scripts/lib/catalog-cache-scenario.mjs"

test("euro formats an amount as the storefront shows it in the dk region", () => {
  assert.equal(euro(100), "€100.00")
  assert.equal(euro(1259), "€1,259.00")
  assert.equal(euro(59.5), "€59.50")
})

test("pagePrices reads the product card prices in page order", () => {
  const html =
    '<p class="a" data-testid="price">€1,259.00</p><span>x</span>' +
    '<p data-testid="price" class="b"> €59.00 </p><p data-testid="product-price">€1.00</p>'
  assert.deepEqual(pagePrices(html), ["€1,259.00", "€59.00"])
  assert.deepEqual(pagePrices("<main></main>"), [])
})

test("productPagePrice reads the price meta tag of a product page", () => {
  const html =
    '<meta property="product:price:amount" content="110"/>' +
    '<p data-testid="price">€59.00</p>'
  assert.equal(productPagePrice(html), "€110.00")
  assert.equal(productPagePrice("<head></head>"), null)
})

test("catalogRequests keeps only the catalog reads", () => {
  assert.deepEqual(
    catalogRequests([
      "GET /store/customers/me",
      "GET /store/products",
      "GET /store/products/prod_1",
      "GET /store/product-categories",
      "GET /store/collections/pcol_1",
      "GET /store/regions",
      "GET /store/product-options",
      "GET /store/carts/cart_1",
      "POST /store/products/search",
      "GET /store/productsx",
    ]),
    [
      "GET /store/products",
      "GET /store/products/prod_1",
      "GET /store/product-categories",
      "GET /store/collections/pcol_1",
      "GET /store/regions",
      "GET /store/product-options",
    ]
  )
})
