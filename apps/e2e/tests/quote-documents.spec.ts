import { Browser, Locator, Page } from "@playwright/test"
import { readFileSync } from "node:fs"
import {
  deliverQuoteDocument,
  expectPdfOfSentQuote,
  merchantApi,
  readPdfRows,
  sendQuote,
  setQuantity,
} from "./documents"
import {
  backendUrl,
  DocumentQuote,
  fixtures,
  openPage,
  signInToAdmin,
  signInToStorefront,
  storefrontUrl,
} from "./fixtures"
import { expect, test } from "./test"

// The quote PDF on the buyer's and the merchant's quote details (CMPE 48A
// task Q4). The worker publishes each sent revision to the Pub/Sub emulator,
// and each test delivers the request of its quote to the quote document
// function, which writes to the Cloud Storage emulator.

const { buyer, otherBuyer, documentQuotes, documents } = fixtures

test.skip(
  !documents,
  "The run has no Pub/Sub and Cloud Storage emulators for the quote documents"
)

const buyerQuoteUrl = (quote: DocumentQuote) =>
  `${storefrontUrl}/dk/account/quotes/details/${quote.id}`
const merchantQuoteUrl = (quote: DocumentQuote) =>
  `${backendUrl}/app/quotes/${quote.id}`

const documentPanel = (page: Page) => page.getByTestId("quote-document")

const expectState = (panel: Locator, state: string) =>
  expect(panel).toHaveAttribute("data-state", state)

/** Downloads the PDF from the panel and returns its file name and bytes. */
const downloadPdf = async (page: Page) => {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    documentPanel(page).getByRole("button", { name: "Download PDF" }).click(),
  ])
  const path = await download.path()
  return {
    fileName: download.suggestedFilename(),
    data: readFileSync(path),
  }
}

/** A signed-in merchant page in its own browser context. */
const merchantPage = async (browser: Browser) => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await signInToAdmin(page)
  return page
}

test("a pending PDF becomes ready for the buyer and the merchant, who download the sent revision", async ({
  page,
  browser,
}) => {
  const quote = documentQuotes.ready
  const api = await merchantApi()
  await setQuantity(api, quote, 2)
  const sent = await sendQuote(api, quote)
  expect(sent.revision).toBe(1)

  // Open the merchant page first. Its first load is slow on a development
  // server, and the buyer's poll of about one minute starts after it.
  const merchant = await merchantPage(browser)
  await openPage(merchant, merchantQuoteUrl(quote))
  await expectState(documentPanel(merchant), "pending")

  await signInToStorefront(page, buyer)
  await openPage(page, buyerQuoteUrl(quote))
  const buyerPanel = documentPanel(page)
  await expectState(buyerPanel, "pending")
  await expect(buyerPanel).toContainText("Revision 1")
  await expect(buyerPanel).toContainText("The PDF is being generated")
  await expect(
    buyerPanel.getByRole("button", { name: "Download PDF" })
  ).toHaveCount(0)

  await deliverQuoteDocument(quote.id, sent.revision)

  // The pages poll the pending state, so they show the PDF without a reload.
  await expectState(buyerPanel, "ready")
  await expect(buyerPanel).toContainText("KB")
  // The merchant page may have reached the end of its poll bound while the
  // buyer signed in, so read its state again.
  await merchant.reload()
  await expectState(documentPanel(merchant), "ready")

  const buyerPdf = await downloadPdf(page)
  expect(buyerPdf.fileName).toBe(`quote-${quote.displayId}-r1.pdf`)
  expect(buyerPdf.data.subarray(0, 5).toString()).toBe("%PDF-")
  expectPdfOfSentQuote(await readPdfRows(buyerPdf.data), quote.id, sent)

  const merchantPdf = await downloadPdf(merchant)
  expect(merchantPdf.fileName).toBe(`quote-${quote.displayId}-r1.pdf`)
  expect(merchantPdf.data.equals(buyerPdf.data)).toBe(true)

  await merchant.context().close()
  await api.dispose()
})

test("a failed PDF shows its redacted reason and no download", async ({
  page,
  browser,
}) => {
  const quote = documentQuotes.failed
  const api = await merchantApi()
  const sent = await sendQuote(api, quote)

  await signInToStorefront(page, buyer)
  await openPage(page, buyerQuoteUrl(quote))
  const buyerPanel = documentPanel(page)
  await expectState(buyerPanel, "pending")

  // A quantity that is not a decimal makes the function fail the revision.
  await deliverQuoteDocument(quote.id, sent.revision, (envelope) => {
    envelope.snapshot.lines[0].quantity = "two"
  })

  await expectState(buyerPanel, "failed")
  await expect(buyerPanel).toContainText(
    "The PDF of this revision could not be generated."
  )
  await expect(buyerPanel).toContainText("Reason: INVALID_SNAPSHOT")
  await expect(buyerPanel).not.toContainText("quotes/")
  await expect(
    buyerPanel.getByRole("button", { name: "Download PDF" })
  ).toHaveCount(0)

  const file = await page.request.get(
    `${storefrontUrl}/api/quotes/${quote.id}/document/file`
  )
  expect(file.status()).toBe(409)

  const merchant = await merchantPage(browser)
  await openPage(merchant, merchantQuoteUrl(quote))
  await expectState(documentPanel(merchant), "failed")
  await expect(documentPanel(merchant)).toContainText(
    "Reason: INVALID_SNAPSHOT"
  )

  await merchant.context().close()
  await api.dispose()
})

test("a reopened quote keeps the PDF of the sent revision after the draft changes", async ({
  page,
  browser,
}) => {
  const quote = documentQuotes.reopened
  const api = await merchantApi()
  await setQuantity(api, quote, 2)
  const first = await sendQuote(api, quote)
  await deliverQuoteDocument(quote.id, first.revision)

  // The buyer rejects the quote, so the merchant can edit it again.
  await signInToStorefront(page, buyer)
  await openPage(page, buyerQuoteUrl(quote))
  await expectState(documentPanel(page), "ready")
  await page.getByRole("button", { name: "Reject Quote" }).click()
  await page.getByRole("button", { name: "Continue" }).click()
  await expect(page.getByText("Customer Rejected").first()).toBeVisible()

  // The merchant changes the live draft after the send.
  await setQuantity(api, quote, 3)
  const draft = await api.get(`/admin/quotes/${quote.id}/preview`)
  const { order } = (await draft.json()) as {
    order: { items: { id: string; quantity: number }[] }
  }
  expect(order.items.find((item) => item.id === quote.itemId)?.quantity).toBe(
    3
  )

  await openPage(page, buyerQuoteUrl(quote))
  const buyerPanel = documentPanel(page)
  await expectState(buyerPanel, "ready")
  await expect(buyerPanel).toContainText("Revision 1")
  const buyerPdf = await downloadPdf(page)
  const rows = await readPdfRows(buyerPdf.data)
  expectPdfOfSentQuote(rows, quote.id, first)
  // The draft now has 3 units, which the PDF of revision 1 must not show.
  expect(
    rows.filter((row) =>
      row.endsWith(` ${(first.unitPrice * 3).toFixed(2)}`)
    )
  ).toEqual([])

  const merchant = await merchantPage(browser)
  await openPage(merchant, merchantQuoteUrl(quote))
  const merchantPanel = documentPanel(merchant)
  await expectState(merchantPanel, "ready")
  await expect(merchantPanel).toContainText(
    "Changes after revision 1 are not in the PDF until you send the quote again."
  )
  const merchantPdf = await downloadPdf(merchant)
  expect(merchantPdf.data.equals(buyerPdf.data)).toBe(true)

  // A new send replaces the document with the PDF of revision 2.
  const second = await sendQuote(api, quote)
  expect(second.revision).toBe(2)
  expect(second.quantity).toBe(3)
  await merchant.reload()
  await expectState(merchantPanel, "pending")
  await expect(merchantPanel).toContainText("Revision 2")
  await deliverQuoteDocument(quote.id, second.revision)
  await expectState(merchantPanel, "ready")
  const secondPdf = await downloadPdf(merchant)
  expect(secondPdf.fileName).toBe(`quote-${quote.displayId}-r2.pdf`)
  expectPdfOfSentQuote(await readPdfRows(secondPdf.data), quote.id, second)

  await merchant.context().close()
  await api.dispose()
})

test("another buyer and a signed-out visitor get no document state", async ({
  page,
  browser,
}) => {
  const quote = documentQuotes.ready

  // The page streams behind a loading state, so the not found page has the
  // status 200 (issue #168).
  await signInToStorefront(page, otherBuyer)
  await openPage(page, buyerQuoteUrl(quote))
  await expect(page.getByText("Page not found")).toBeVisible()
  await expect(documentPanel(page)).toHaveCount(0)

  for (const path of ["document", "document/file"]) {
    const answer = await page.request.get(
      `${storefrontUrl}/api/quotes/${quote.id}/${path}`
    )
    expect(answer.status()).toBe(404)
    const body = await answer.text()
    expect(body).not.toContain("revision")
    expect(body).not.toContain("%PDF")
  }

  const visitor = await browser.newContext()
  for (const path of ["document", "document/file"]) {
    const answer = await visitor.request.get(
      `${storefrontUrl}/api/quotes/${quote.id}/${path}`
    )
    expect(answer.status()).toBe(401)
  }
  await visitor.close()
})
