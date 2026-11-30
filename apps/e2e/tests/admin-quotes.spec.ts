import { expect, test } from "./test"
import { backendUrl, fixtures, openPage, signInToAdmin } from "./fixtures"

const { buyer, companyA, quote, sendQuote } = fixtures

test.beforeEach(async ({ page }) => {
  await signInToAdmin(page)
})

test("quote details show the buyer's spending limit and company", async ({
  page,
}) => {
  await openPage(page, `${backendUrl}/app/quotes/${quote.id}`)

  await expect(page.getByRole("link", { name: buyer.email })).toBeVisible()
  // Company A uses USD; the quote's draft order uses EUR.
  await expect(page.getByText("Spending Limit").locator("..")).toContainText(
    "$1,000.00"
  )
  await expect(page.getByRole("link", { name: companyA.name })).toHaveAttribute(
    "href",
    `/app/companies/${companyA.id}`
  )
  await expect(page.getByText("NaN")).toHaveCount(0)
})

test("an edit of a grouped quote price keeps the edited value", async ({
  page,
}) => {
  await openPage(page, `${backendUrl}/app/quotes/${quote.id}/manage`)

  const dialog = page.getByRole("dialog")
  await dialog.locator('button[aria-haspopup="menu"]').first().click()
  await page.getByRole("menuitem", { name: "Update Price" }).click()

  const price = dialog.getByRole("textbox")
  await price.fill("1500")
  await price.press("Tab")
  await expect(price).toHaveValue("1,500")
  await expect(dialog.getByText("€1,500.00").first()).toBeVisible()

  await price.click()
  await price.press("End")
  await price.press("Backspace")
  await price.press("Tab")
  await expect(price).toHaveValue("150")
  await expect(dialog.getByText("€150.00").first()).toBeVisible()
  await expect(dialog.getByText("NaN")).toHaveCount(0)
})

test("a send after a concurrent edit asks for a new review, and the reviewed send succeeds", async ({
  page,
}) => {
  await openPage(page, `${backendUrl}/app/quotes/${sendQuote.id}`)
  const send = page.getByRole("button", { name: "Send Quote" })
  await expect(send).toBeEnabled()

  // Another merchant session changes the draft after this page loaded its
  // preview, so the page holds a stale edit version.
  const edit = await page.request.post(
    `${backendUrl}/admin/order-edits/${sendQuote.draftOrderId}/items/item/${sendQuote.itemId}`,
    { data: { quantity: 2 } }
  )
  expect(edit.ok()).toBe(true)

  await send.click()
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(
    page.getByText(
      "The quote changed after you reviewed it. Review the quote again."
    )
  ).toBeVisible()

  // The page reloaded the preview with the edit, so the send now succeeds.
  await expect(page.getByText("2x")).toBeVisible()
  await expect(send).toBeEnabled()
  await send.click()
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page.getByText("Successfully sent quote to customer")).toBeVisible()
  await expect(send).toHaveCount(0)

  const preview = await page.request.get(
    `${backendUrl}/admin/quotes/${sendQuote.id}/preview`
  )
  expect(preview.ok()).toBe(true)
  const { edit_version } = await preview.json()
  const retry = await page.request.post(
    `${backendUrl}/admin/quotes/${sendQuote.id}/send`,
    { data: { edit_version } }
  )
  expect(retry.ok()).toBe(true)
  expect((await retry.json()).revision).toEqual(
    expect.objectContaining({ revision: 1 })
  )
})
