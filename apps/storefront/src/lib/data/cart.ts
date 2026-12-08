"use server"

import { sdk } from "@/lib/config"
import {
  CheckoutActionResult,
  checkoutFailure,
  GENERIC_MESSAGE,
  MISSING_CART_MESSAGE,
} from "@/lib/util/checkout-error"
import medusaError from "@/lib/util/medusa-error"
import { addLineItemsBulk } from "@/lib/util/server-cart"
import { StoreApprovalResponse } from "@/types/approval"
import { B2BCart } from "@/types/global"
import { FetchError } from "@medusajs/js-sdk"
import { HttpTypes, StoreCart } from "@medusajs/types"
import { track } from "@vercel/analytics/server"
import { revalidateTag } from "next/cache"
import { redirect } from "next/navigation"
import {
  getAuthHeaders,
  getCacheOptions,
  getCacheTag,
  getCartId,
  removeCartId,
  setCartId,
} from "./cookies"
import { retrieveCustomer, retrieveCustomerOrThrow } from "./customer"
import { getRegion } from "./regions"

/**
 * Query of a cart mutation whose caller does not use the returned cart.
 *
 * The backend reads the cart again after each mutation to return it, and the
 * default fields (items with their products and variants, promotions,
 * addresses and totals) cost 10 to 15 PostgreSQL statements. These actions
 * revalidate the cart's cache tag and read the cart again on the next render,
 * so they ask for the cart ID only (#268, #334).
 */
const CART_ID_ONLY = { fields: "id" }

/**
 * Reads a cart. Returns null only when the API answers 404, so the cart is
 * gone. Any other failure, such as the API's 503 when it is busy (#275), is
 * thrown: the cart may still exist.
 */
async function fetchCart(cartId: string): Promise<B2BCart | null> {
  const headers = {
    ...(await getAuthHeaders()),
  }

  const next = {
    ...(await getCacheOptions("carts")),
  }

  return await sdk.client
    .fetch<HttpTypes.StoreCartResponse>(`/store/carts/${cartId}`, {
      credentials: "include",
      method: "GET",
      query: {
        fields:
          "*items, *region, *items.product, *items.variant, +items.thumbnail, +items.metadata, *promotions, *company, *company.approval_settings, *customer, *approvals, +completed_at, *approval_status, +shipping_methods.name",
      },
      headers,
      next,
    })
    .then(({ cart }) => {
      return cart as B2BCart
    })
    .catch((error) => {
      if (error instanceof FetchError && error.status === 404) {
        return null
      }
      throw error
    })
}

/**
 * The cart to show, or null when the shopper has no cart or the API answers
 * 404. Any other failure, such as the API's 503 when it is busy (#275), is
 * thrown, so the checkout can tell a missing cart from a failed read (#279).
 */
export async function retrieveCartOrThrow(id?: string) {
  const cartId = id || (await getCartId())

  return cartId ? await fetchCart(cartId) : null
}

/** The cart to show, or null when there is none or the read failed. */
export async function retrieveCart(id?: string) {
  return await retrieveCartOrThrow(id).catch(() => null)
}

/**
 * The cart of the cookie, or a new one when there is none. A failed read of
 * the cart or the customer is thrown, not taken for "no cart": a new cart
 * would replace the cookie and lose the shopper's cart (#275).
 */
export async function getOrSetCart(countryCode: string) {
  const cartId = await getCartId()
  let cart = cartId ? await fetchCart(cartId) : null
  const region = await getRegion(countryCode)

  if (!region) {
    throw new Error(`Region not found for country code: ${countryCode}`)
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  if (!cart) {
    const customer = await retrieveCustomerOrThrow()
    const body = {
      region_id: region.id,
      metadata: {
        company_id: customer?.employee?.company_id,
      },
    }

    const cartResp = await sdk.store.cart.create(body, CART_ID_ONLY, headers)

    setCartId(cartResp.cart.id)

    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag, { expire: 0 })

    cart = await retrieveCart()
  }

  if (cart && cart?.region_id !== region.id) {
    await sdk.store.cart.update(
      cart.id,
      { region_id: region.id },
      CART_ID_ONLY,
      headers
    )
    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag, { expire: 0 })
  }

  return cart
}

export async function updateCart(data: HttpTypes.StoreUpdateCart) {
  const cartId = await getCartId()

  if (!cartId) {
    throw new Error("No existing cart found, please create one before updating")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  return sdk.store.cart
    .update(cartId, data, {}, headers)
    .then(async ({ cart }) => {
      const fullfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fullfillmentCacheTag, { expire: 0 })
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag, { expire: 0 })
      return cart
    })
    .catch(medusaError)
}

export type AddToCartResult = {
  error?: { code: "cart_pending_approval"; message: string }
}

const addToCartRejection = (error: unknown): AddToCartResult => {
  if (
    error instanceof FetchError &&
    error.status === 400 &&
    error.message === "Cart is pending approval"
  ) {
    return { error: { code: "cart_pending_approval", message: error.message } }
  }

  return medusaError(error)
}

const revalidateCartItems = async () => {
  const fullfillmentCacheTag = await getCacheTag("fulfillment")
  revalidateTag(fullfillmentCacheTag, { expire: 0 })
  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag, { expire: 0 })
}

export async function addToCart({
  variantId,
  quantity,
  countryCode,
}: {
  variantId: string
  quantity: number
  countryCode: string
}): Promise<AddToCartResult> {
  if (!variantId) {
    throw new Error("Missing variant ID when adding to cart")
  }

  const cart = await getOrSetCart(countryCode)
  if (!cart) {
    throw new Error("Error retrieving or creating cart")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  try {
    await sdk.store.cart.createLineItem(
      cart.id,
      {
        variant_id: variantId,
        quantity,
      },
      CART_ID_ONLY,
      headers
    )
  } catch (error) {
    return addToCartRejection(error)
  }

  await revalidateCartItems()
  return {}
}

export async function addToCartBulk({
  lineItems,
  countryCode,
}: {
  lineItems: HttpTypes.StoreAddCartLineItem[]
  countryCode: string
}): Promise<AddToCartResult> {
  const cart = await getOrSetCart(countryCode)

  if (!cart) {
    throw new Error("Error retrieving or creating cart")
  }

  // The SDK rejects non-2xx responses, so a refused request reaches the caller.
  try {
    await addLineItemsBulk(
      cart.id,
      lineItems,
      (await getAuthHeaders()) as Record<string, string>
    )
  } catch (error) {
    return addToCartRejection(error)
  }

  await revalidateCartItems()
  return {}
}

export async function updateLineItem({
  lineId,
  data,
}: {
  lineId: string
  data: HttpTypes.StoreUpdateCartLineItem
}) {
  if (!lineId) {
    throw new Error("Missing lineItem ID when updating line item")
  }

  const cartId = await getCartId()

  if (!cartId) {
    throw new Error("Missing cart ID when updating line item")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  await sdk.store.cart
    .updateLineItem(cartId, lineId, data, CART_ID_ONLY, headers)
    .then(async () => {
      const fullfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fullfillmentCacheTag, { expire: 0 })
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag, { expire: 0 })
    })
    .catch(medusaError)
}

export async function deleteLineItem(lineId: string) {
  if (!lineId) {
    throw new Error("Missing lineItem ID when deleting line item")
  }

  const cartId = await getCartId()
  if (!cartId) {
    throw new Error("Missing cart ID when deleting line item")
  }

  const headers = {
    ...(await getAuthHeaders()),
  }

  await sdk.store.cart
    .deleteLineItem(cartId, lineId, CART_ID_ONLY, headers)
    .then(async () => {
      const fullfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fullfillmentCacheTag, { expire: 0 })
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag, { expire: 0 })
    })
    .catch(medusaError)
}

export async function emptyCart() {
  const cart = await retrieveCart()
  if (!cart) {
    throw new Error("No existing cart found when emptying cart")
  }

  for (const item of cart.items || []) {
    await deleteLineItem(item.id)
  }

  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag, { expire: 0 })
}

const revalidateCart = async () => {
  const cartCacheTag = await getCacheTag("carts")
  revalidateTag(cartCacheTag, { expire: 0 })
}

// The checkout actions below return a failure for the buyer instead of
// throwing it, because a production build hides the message of a thrown
// error (#278).

/** Updates the cart of the checkout and revalidates its cache tags. */
const updateCheckoutCart = async (
  action: string,
  data: HttpTypes.StoreUpdateCart
): Promise<CheckoutActionResult> => {
  const cartId = await getCartId()

  if (!cartId) {
    return { error: MISSING_CART_MESSAGE }
  }

  try {
    await sdk.store.cart.update(
      cartId,
      data,
      CART_ID_ONLY,
      await getAuthHeaders()
    )
  } catch (error) {
    return checkoutFailure(action, error)
  }

  await revalidateCartItems()

  return {}
}

export async function setShippingMethod({
  cartId,
  shippingMethodId,
}: {
  cartId: string
  shippingMethodId: string
}): Promise<CheckoutActionResult> {
  try {
    await sdk.store.cart.addShippingMethod(
      cartId,
      { option_id: shippingMethodId },
      CART_ID_ONLY,
      await getAuthHeaders()
    )
  } catch (error) {
    return checkoutFailure("setShippingMethod", error)
  }

  await revalidateCart()

  return {}
}

export async function initiatePaymentSession(
  cart: B2BCart,
  data: {
    provider_id: string
    context?: Record<string, unknown>
  }
): Promise<CheckoutActionResult> {
  try {
    await sdk.store.payment.initiatePaymentSession(
      cart as StoreCart,
      data,
      {},
      await getAuthHeaders()
    )
  } catch (error) {
    return checkoutFailure("initiatePaymentSession", error)
  }

  await revalidateCart()

  return {}
}

export async function applyPromotions(codes: string[]) {
  const cartId = await getCartId()
  if (!cartId) {
    throw new Error("No existing cart found")
  }

  await updateCart({ promo_codes: codes })
    .then(async () => {
      const cartCacheTag = await getCacheTag("carts")
      revalidateTag(cartCacheTag, { expire: 0 })
      const fullfillmentCacheTag = await getCacheTag("fulfillment")
      revalidateTag(fullfillmentCacheTag, { expire: 0 })
    })
    .catch(medusaError)
}

export async function applyGiftCard(code: string) {
  //   const cartId = getCartId()
  //   if (!cartId) return "No cartId cookie found"
  //   try {
  //     await updateCart(cartId, { gift_cards: [{ code }] }).then(() => {
  //       revalidateTag(getCacheTag("carts"))
  //     })
  //   } catch (error: any) {
  //     throw error
  //   }
}

export async function removeDiscount(code: string) {
  // const cartId = getCartId()
  // if (!cartId) return "No cartId cookie found"
  // try {
  //   await deleteDiscount(cartId, code)
  //   revalidateTag(getCacheTag("carts"))
  // } catch (error: any) {
  //   throw error
  // }
}

export async function removeGiftCard(
  codeToRemove: string,
  giftCards: any[]
  // giftCards: GiftCard[]
) {
  //   const cartId = getCartId()
  //   if (!cartId) return "No cartId cookie found"
  //   try {
  //     await updateCart(cartId, {
  //       gift_cards: [...giftCards]
  //         .filter((gc) => gc.code !== codeToRemove)
  //         .map((gc) => ({ code: gc.code })),
  //     }).then(() => {
  //       revalidateTag(getCacheTag("carts"))
  //     })
  //   } catch (error: any) {
  //     throw error
  //   }
}

export async function submitPromotionForm(
  currentState: unknown,
  formData: FormData
) {
  const code = formData.get("code") as string
  try {
    await applyPromotions([code])
  } catch (e: any) {
    return e.message
  }
}

const addressFromForm = (formData: FormData, prefix: string) => ({
  first_name: formData.get(`${prefix}.first_name`),
  last_name: formData.get(`${prefix}.last_name`),
  address_1: formData.get(`${prefix}.address_1`),
  address_2: "",
  company: formData.get(`${prefix}.company`),
  postal_code: formData.get(`${prefix}.postal_code`),
  city: formData.get(`${prefix}.city`),
  country_code: formData.get(`${prefix}.country_code`),
  province: formData.get(`${prefix}.province`),
  phone: formData.get(`${prefix}.phone`),
})

// TODO: Pass a POJO instead of a form entity here
export async function setShippingAddress(
  formData: FormData
): Promise<CheckoutActionResult> {
  const customer = await retrieveCustomer()
  // Keep the e-mail address of the cart when neither is known, for example
  // when the customer could not be read.
  const email = customer?.email || formData.get("email")

  return updateCheckoutCart("setShippingAddress", {
    shipping_address: addressFromForm(formData, "shipping_address"),
    ...(email ? { email } : {}),
  } as HttpTypes.StoreUpdateCart)
}

export async function setBillingAddress(
  formData: FormData
): Promise<CheckoutActionResult> {
  return saveBillingAddress(
    addressFromForm(formData, "billing_address") as HttpTypes.StoreAddAddress
  )
}

export async function saveBillingAddress(
  billingAddress: HttpTypes.StoreAddAddress
): Promise<CheckoutActionResult> {
  return updateCheckoutCart("setBillingAddress", {
    billing_address: billingAddress,
  })
}

export async function setContactDetails(
  formData: FormData
): Promise<CheckoutActionResult> {
  return updateCheckoutCart("setContactDetails", {
    email: formData.get("email") as string,
    metadata: {
      invoice_recipient: formData.get("invoice_recipient"),
      cost_center: formData.get("cost_center"),
      requisition_number: formData.get("requisition_number"),
      door_code: formData.get("door_code"),
      notes: formData.get("notes"),
    },
  })
}

/**
 * Completes the cart and redirects to the order confirmation. Returns the
 * failure for the buyer when the cart is not completed.
 */
export async function placeOrder(
  cartId?: string
): Promise<CheckoutActionResult> {
  const id = cartId || (await getCartId())

  if (!id) {
    return { error: MISSING_CART_MESSAGE }
  }

  const cartsTag = await getCacheTag("carts")
  const ordersTag = await getCacheTag("orders")
  const approvalsTag = await getCacheTag("approvals")

  let response: HttpTypes.StoreCompleteCartResponse

  try {
    // The order confirmation page reads the order, so the response carries
    // only what the redirect below needs. Medusa drops a nested order field
    // such as shipping_address.country_code without an error, so it asks for
    // the whole address.
    response = await sdk.store.cart.complete(
      id,
      { fields: "id,*shipping_address" },
      await getAuthHeaders()
    )
  } catch (error) {
    return checkoutFailure("placeOrder", error)
  }

  if (response.type === "cart") {
    console.error("Checkout action placeOrder failed:", response.error)
    return { error: response.error?.message || GENERIC_MESSAGE }
  }

  track("order_completed", {
    order_id: response.order.id,
  })

  revalidateTag(cartsTag, { expire: 0 })
  revalidateTag(ordersTag, { expire: 0 })
  revalidateTag(approvalsTag, { expire: 0 })

  await removeCartId()

  redirect(
    `/${response.order.shipping_address?.country_code?.toLowerCase()}/order/confirmed/${
      response.order.id
    }`
  )
}

/**
 * Updates the countrycode param and revalidates the regions cache
 * @param regionId
 * @param countryCode
 */
export async function updateRegion(countryCode: string, currentPath: string) {
  const cartId = await getCartId()
  const region = await getRegion(countryCode)

  if (!region) {
    throw new Error(`Region not found for country code: ${countryCode}`)
  }

  if (cartId) {
    await updateCart({ region_id: region.id })
    const cartCacheTag = await getCacheTag("carts")
    revalidateTag(cartCacheTag, { expire: 0 })
  }

  const regionCacheTag = await getCacheTag("regions")
  revalidateTag(regionCacheTag, { expire: 0 })

  redirect(`/${countryCode}${currentPath}`)
}

export async function createCartApproval(
  cartId: string
): Promise<CheckoutActionResult> {
  const headers = {
    "Content-Type": "application/json",
    ...(await getAuthHeaders()),
  }

  try {
    await sdk.client.fetch<StoreApprovalResponse>(
      `/store/carts/${cartId}/approvals`,
      {
        method: "POST",
        headers,
        credentials: "include",
      }
    )
  } catch (error) {
    return checkoutFailure("createCartApproval", error)
  }

  await revalidateCart()

  const approvalsCacheTag = await getCacheTag("approvals")
  revalidateTag(approvalsCacheTag, { expire: 0 })

  return {}
}
