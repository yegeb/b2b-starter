import { expect, test } from "./test"
import {
  backendUrl,
  fixtures,
  openPage,
  serverBackendRequests,
  signInToStorefront,
  storefrontUrl,
} from "./fixtures"

const { carts, deliveryBuyer, publishableKey } = fixtures

type BackendCart = {
  total: number
  shipping_total: number
  shipping_methods: { name: string }[]
}

test("a chosen delivery method replaces the previous one and updates the cart totals", async ({
  page,
  request,
}) => {
  const { token } = await (
    await request.post(`${backendUrl}/auth/customer/emailpass`, {
      data: { email: deliveryBuyer.email, password: deliveryBuyer.password },
    })
  ).json()
  const backendCart = async (): Promise<BackendCart> => {
    const response = await request.get(
      `${backendUrl}/store/carts/${carts.delivery}?fields=total,shipping_total,*shipping_methods`,
      {
        headers: {
          authorization: `Bearer ${token}`,
          "x-publishable-api-key": publishableKey,
        },
      }
    )
    expect(response.ok()).toBe(true)
    return (await response.json()).cart
  }

  await signInToStorefront(page, deliveryBuyer)
  await page
    .context()
    .addCookies([
      { name: "_medusa_cart_id", value: carts.delivery, url: storefrontUrl },
    ])
  await openPage(page, `${storefrontUrl}/dk/checkout?step=delivery`)

  const shipping = page.getByTestId("cart-shipping")
  const total = page.getByTestId("cart-total")
  await expect(shipping).toHaveAttribute("data-value", "0")

  const shippingMethodsPath = `/store/carts/${carts.delivery}/shipping-methods`
  const choose = async (name: string) => {
    const sent = serverBackendRequests().length
    await page.getByRole("radio", { name }).click()
    // The checkout does not read the response, so the storefront asks only
    // for the cart ID (#268).
    await expect
      .poll(() =>
        serverBackendRequests()
          .slice(sent)
          .filter(
            ({ method, path }) =>
              method === "POST" && path.startsWith(shippingMethodsPath)
          )
          .map(({ path }) => path)
      )
      .toEqual([`${shippingMethodsPath}?fields=id`])
    await expect(page.getByRole("radio", { name })).toBeChecked()

    // The summary shows the totals of the backend cart, which holds only the
    // chosen method.
    const cart = await backendCart()
    expect(cart.shipping_methods.map((method) => method.name)).toEqual([name])
    expect(cart.shipping_total).toBeGreaterThan(0)
    await expect(shipping).toHaveAttribute(
      "data-value",
      String(cart.shipping_total)
    )
    await expect(total).toHaveAttribute("data-value", String(cart.total))
  }

  await choose("Standard Shipping")
  await choose("Express Shipping")
  await expect(page.getByTestId("submit-delivery-option-button")).toBeEnabled()
})
