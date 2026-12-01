import {
  backendUrl,
  fixtures,
  openPage,
  signInToAdmin,
  signInToStorefront,
  storefrontUrl,
} from "./fixtures"
import { expect, test } from "./test"

// The layout of the label rows and the columns of the quote details pages
// (issue #169).

const { buyer, quote } = fixtures

test("the buyer's quote details keep a gap between the email label and the address", async ({
  page,
}) => {
  // At this width the side column is narrow, and the address used to touch
  // its label.
  await page.setViewportSize({ width: 1200, height: 900 })
  await signInToStorefront(page, buyer)
  await openPage(page, `${storefrontUrl}/dk/account/quotes/details/${quote.id}`)

  const row = page
    .getByRole("heading", { name: "Customer" })
    .locator("xpath=..")
    .getByText("Email", { exact: true })
    .locator("xpath=..")
  const label = await row.getByText("Email", { exact: true }).boundingBox()
  const address = await row.getByText(buyer.email).boundingBox()
  expect(label).not.toBeNull()
  expect(address).not.toBeNull()

  // The address starts to the right of the end of its label.
  expect(address!.x - (label!.x + label!.width)).toBeGreaterThan(0)
  // The address stays inside its row.
  const rowBox = await row.boundingBox()
  expect(address!.x + address!.width).toBeLessThanOrEqual(
    rowBox!.x + rowBox!.width + 0.5
  )
})

for (const width of [1100, 1250]) {
  test(`the Admin quote details align the tops of both columns at ${width}px`, async ({
    page,
  }) => {
    // Between the lg (1024px) and xl (1280px) breakpoints the page shows two
    // columns, and the side column used to start 8px lower.
    await page.setViewportSize({ width, height: 900 })
    await signInToAdmin(page)
    await openPage(page, `${backendUrl}/app/quotes/${quote.id}`)

    const panel = page.getByTestId("quote-document")
    await expect(panel).toBeVisible()
    const [left, right] = await panel.evaluate((element) => {
      const column = element.parentElement!
      const sibling = column.previousElementSibling!
      return [
        sibling.getBoundingClientRect().top,
        column.getBoundingClientRect().top,
      ]
    })
    // The columns are side by side, not stacked.
    const [leftX, rightX] = await panel.evaluate((element) => {
      const column = element.parentElement!
      return [
        column.previousElementSibling!.getBoundingClientRect().left,
        column.getBoundingClientRect().left,
      ]
    })
    expect(rightX).toBeGreaterThan(leftX)
    expect(Math.abs(right - left)).toBeLessThanOrEqual(1)
  })
}
