import { APIRequestContext, expect, request } from "@playwright/test"
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs"
import { backendUrl, DocumentQuote, fixtures } from "./fixtures"

// Helpers of the quote document tests (CMPE 48A task Q4). See
// scripts/documents.mjs for the pipeline that the run starts.

/** A merchant API client with a bearer token of the synthetic Admin user. */
export const merchantApi = async (): Promise<APIRequestContext> => {
  const login = await request.newContext({ baseURL: backendUrl })
  const auth = await login.post("/auth/user/emailpass", {
    data: fixtures.admin,
  })
  expect(auth.ok()).toBe(true)
  const { token } = (await auth.json()) as { token: string }
  await login.dispose()
  return request.newContext({
    baseURL: backendUrl,
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  })
}

/** The content of the first line that a send freezes in the PDF. */
export type SentQuote = {
  revision: number
  currencyCode: string
  title: string
  quantity: number
  unitPrice: number
  lineTotal: number
  total: number
}

type PreviewItem = {
  id: string
  title: string
  quantity: number
  unit_price: number
  total: number
}

/** Sets the quantity of the quote's line in the draft. */
export const setQuantity = async (
  api: APIRequestContext,
  quote: DocumentQuote,
  quantity: number
) => {
  const edit = await api.post(
    `/admin/order-edits/${quote.draftOrderId}/items/item/${quote.itemId}`,
    { data: { quantity } }
  )
  expect(edit.ok(), await edit.text()).toBe(true)
}

/**
 * Sends the reviewed draft as the merchant and returns the reviewed content
 * of its line, which the PDF of the revision must show.
 */
export const sendQuote = async (
  api: APIRequestContext,
  quote: DocumentQuote
): Promise<SentQuote> => {
  const previewResponse = await api.get(`/admin/quotes/${quote.id}/preview`)
  expect(previewResponse.ok()).toBe(true)
  const { order, edit_version } = (await previewResponse.json()) as {
    order: { total: number; items: PreviewItem[] }
    edit_version: number
  }
  const item = order.items.find((line) => line.id === quote.itemId)
  expect(item).toBeDefined()
  // The preview has no currency, so read it from the quote's draft order.
  const quoteResponse = await api.get(`/admin/quotes/${quote.id}`)
  expect(quoteResponse.ok()).toBe(true)
  const {
    quote: { draft_order },
  } = (await quoteResponse.json()) as {
    quote: { draft_order: { currency_code: string } }
  }

  const send = await api.post(`/admin/quotes/${quote.id}/send`, {
    data: { edit_version },
  })
  expect(send.ok(), await send.text()).toBe(true)
  const { revision } = (await send.json()) as { revision: { revision: number } }

  return {
    revision: revision.revision,
    currencyCode: draft_order.currency_code.toUpperCase(),
    title: item!.title,
    quantity: item!.quantity,
    unitPrice: item!.unit_price,
    lineTotal: item!.total,
    total: order.total,
  }
}

type PulledMessage = {
  ackId: string
  message: {
    data: string
    attributes?: Record<string, string>
    messageId: string
    publishTime: string
  }
}

const pipeline = () => {
  if (!fixtures.documents) {
    throw new Error("The run has no quote document pipeline")
  }
  return fixtures.documents
}

const pubsub = async <T>(action: string, body: unknown): Promise<T> => {
  const { pubsubHost, subscription } = pipeline()
  const response = await fetch(
    `http://${pubsubHost}/v1/${subscription}:${action}`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }
  )
  expect(response.ok, `Pub/Sub ${action}`).toBe(true)
  const text = await response.text()
  return (text ? JSON.parse(text) : {}) as T
}

/**
 * Delivers the document request of revision `revision` of the quote to the
 * quote document function, as a push subscription does. The worker
 * published the request when the merchant sent the quote. Other messages go
 * back to the subscription. `change` edits the envelope before the
 * delivery.
 */
export const deliverQuoteDocument = async (
  quoteId: string,
  revision: number,
  change?: (envelope: Record<string, any>) => void
) => {
  const { functionUrl, subscription, topic } = pipeline()
  const eventId = `quote-${quoteId}-sent-r${revision}`
  const deadline = Date.now() + 60_000

  while (Date.now() < deadline) {
    const { receivedMessages = [] } = await pubsub<{
      receivedMessages?: PulledMessage[]
    }>("pull", { maxMessages: 10 })
    const found = receivedMessages.find(
      (entry) => entry.message.attributes?.event_id === eventId
    )
    const others = receivedMessages.filter((entry) => entry !== found)
    if (others.length) {
      await pubsub("modifyAckDeadline", {
        ackIds: others.map((entry) => entry.ackId),
        ackDeadlineSeconds: 0,
      })
    }

    if (found) {
      let data = found.message.data
      if (change) {
        const envelope = JSON.parse(Buffer.from(data, "base64").toString())
        change(envelope)
        data = Buffer.from(JSON.stringify(envelope)).toString("base64")
      }
      // A push endpoint names the topic in its path, as the Functions
      // Framework expects for a Pub/Sub push.
      const response = await fetch(`${functionUrl}/${topic}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          message: { ...found.message, data },
          subscription,
        }),
      })
      expect(response.status, "status of the function").toBeLessThan(300)
      await pubsub("acknowledge", { ackIds: [found.ackId] })
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`The worker did not publish ${eventId}`)
}

/**
 * The text rows of a PDF. The items of each page are grouped by their
 * baseline and sorted from left to right, so one table row of the quote
 * becomes one string.
 */
export const readPdfRows = async (data: Buffer): Promise<string[]> => {
  const task = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: false,
    disableFontFace: true,
    verbosity: 0,
  })
  try {
    const pdf = await task.promise
    const rows: string[] = []
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number)
      const content = await page.getTextContent()
      const lines = new Map<number, { x: number; text: string }[]>()
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue
        const [, , , , x = 0, y = 0] = item.transform as number[]
        const key = Math.round(y)
        lines.set(key, [
          ...(lines.get(key) ?? []),
          { x, text: item.str.trim() },
        ])
      }
      for (const [, line] of [...lines.entries()].sort(([a], [b]) => b - a)) {
        rows.push(
          line
            .sort((a, b) => a.x - b.x)
            .map((entry) => entry.text)
            .join(" ")
        )
      }
      page.cleanup()
    }
    return rows
  } finally {
    await task.destroy()
  }
}

const money = (amount: number) => amount.toFixed(2)

/**
 * Checks that the PDF shows the sent quote: its reference, currency, line
 * quantity and amounts, and total.
 */
export const expectPdfOfSentQuote = (
  rows: string[],
  quoteId: string,
  sent: SentQuote
) => {
  expect(rows).toContain(`Reference ${quoteId}`)
  expect(rows).toContain(`Currency ${sent.currencyCode}`)
  // A long title wraps, so the row holds the start of the title and the
  // amounts of the line.
  const line = rows.find((row) =>
    row.endsWith(
      ` ${sent.quantity} ${money(sent.unitPrice)} ${lineTax(row)} ${money(
        sent.lineTotal
      )}`
    )
  )
  expect(line, `line row in ${JSON.stringify(rows)}`).toBeDefined()
  expect(sent.title.startsWith(line!.split(` ${sent.quantity} `)[0])).toBe(
    true
  )
  expect(rows).toContain(`Total ${sent.currencyCode} ${money(sent.total)}`)
}

/** The tax column of a line row, the second last amount. */
const lineTax = (row: string) => row.split(" ").at(-2) ?? ""
