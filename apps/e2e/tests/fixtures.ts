import { expect, Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import { openPage, required, storefrontUrl } from "./storefront"

export { openPage, storefrontUrl }

type Credentials = { email: string; password: string; customerId: string }

export type Fixtures = {
  publishableKey: string
  admin: { email: string; password: string }
  companyA: { id: string; name: string }
  buyer: Credentials
  colleague: Credentials
  approver: Credentials
  otherBuyer: Credentials
  shopper: Credentials
  lateApprovalBuyer: Credentials
  deliveryBuyer: Credentials
  laptop: {
    handle: string
    title: string
    variants: { title: string; sku: string }[]
  }
  carts: {
    buyer: string
    colleague: string
    otherCompany: string
    lateApproval: string
    delivery: string
  }
  quote: { id: string; draftOrderId: string }
  sendQuote: { id: string; draftOrderId: string; itemId: string }
  documentQuotes: Record<"ready" | "failed" | "reopened", DocumentQuote>
  /** The quote document pipeline, or null when the run has no emulators. */
  documents: {
    pubsubHost: string
    subscription: string
    /** The topic path, which a push endpoint names. */
    topic: string
    functionUrl: string
  } | null
}

export type DocumentQuote = {
  id: string
  draftOrderId: string
  itemId: string
  displayId: number
}

export const fixtures = JSON.parse(
  readFileSync(required("E2E_FIXTURES"), "utf8")
) as Fixtures
export const backendUrl = required("E2E_BACKEND_URL")

export type ServerBackendRequest = {
  method: string
  path: string
  origin: string | null
}

// The requests that the storefront server sent to its server-side backend URL.
export const serverBackendRequests = () =>
  readFileSync(required("E2E_SERVER_BACKEND_LOG"), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as ServerBackendRequest)

// Approval cards label a cart with the last four characters of its ID.
export const cartLabel = (cartId: string) => `#${cartId.slice(-4)}`

export const signInToStorefront = async (
  page: Page,
  { email, password }: Credentials
) => {
  await openPage(page, `${storefrontUrl}/dk/account`)
  await page.getByTestId("email-input").fill(email)
  await page.getByTestId("password-input").fill(password)
  await page.getByTestId("sign-in-button").click()
  await expect(page.getByText(email)).toBeVisible()
}

export const submitAdminLogin = async (
  page: Page,
  { email, password }: { email: string; password: string }
) => {
  await page.getByRole("textbox", { name: "Email" }).fill(email)
  await page.locator('input[type="password"]').fill(password)
  await page.getByRole("button", { name: "Continue with Email" }).click()
}

export const signInToAdmin = async (page: Page) => {
  await openPage(page, `${backendUrl}/app/login`)
  await submitAdminLogin(page, fixtures.admin)
  await page.waitForURL((url) => !url.pathname.endsWith("/login"))
}
