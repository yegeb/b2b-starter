import "server-only"

import { MEDUSA_BACKEND_URL } from "@/lib/config"
import { getAuthHeaders } from "@/lib/data/cookies"

/**
 * Forwards a buyer's request for the PDF of a quote to the Store API (CMPE
 * 48A task Q4).
 *
 * The storefront keeps the buyer's token in an HTTP-only cookie, so the
 * browser cannot call the Store document routes itself. The routes under
 * `/api/quotes/:id/document` read the token on the server and forward it.
 * The Store API checks that the buyer owns the quote and selects the last
 * sent revision. The answer holds no storage location, and each answer has
 * private, no-store caching.
 *
 * | Kind     | Store API route                        |
 * | -------- | -------------------------------------- |
 * | `status` | `GET /store/quotes/:id/document`       |
 * | `file`   | `GET /store/quotes/:id/document/file`  |
 */

const NO_STORE = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
}

/** Quote IDs such as `quo_01J...`. Another value never reaches the API. */
const QUOTE_ID = /^[A-Za-z0-9_-]{1,64}$/

/** A slower answer of the API becomes 503, so no request hangs. */
const UPSTREAM_TIMEOUT_MS = 8_000

/** The API answers that the browser gets unchanged. */
const FORWARDED_STATUSES = new Set([200, 202, 401, 404, 409, 503])

const json = (status: number, body: unknown) =>
  Response.json(body, { status, headers: NO_STORE })

const unavailable = () =>
  json(503, {
    type: "unavailable",
    message: "The quote document is temporarily unavailable",
  })

export const forwardQuoteDocument = async (
  quoteId: string,
  kind: "status" | "file"
): Promise<Response> => {
  const auth = await getAuthHeaders()
  if (!("authorization" in auth)) {
    return json(401, { type: "unauthorized", message: "Unauthorized" })
  }

  if (!QUOTE_ID.test(quoteId)) {
    return json(404, {
      type: "not_found",
      message: "Quote id not found",
    })
  }

  const path = `/store/quotes/${quoteId}/document${
    kind === "file" ? "/file" : ""
  }`
  let upstream: Response
  try {
    upstream = await fetch(`${MEDUSA_BACKEND_URL.replace(/\/+$/, "")}${path}`, {
      headers: {
        ...auth,
        accept: kind === "file" ? "application/pdf" : "application/json",
        "x-publishable-api-key":
          process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY ?? "",
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    })
  } catch {
    return unavailable()
  }

  if (kind === "file" && upstream.status === 200) {
    const headers: Record<string, string> = {
      ...NO_STORE,
      "Content-Type": "application/pdf",
      "Content-Disposition":
        upstream.headers.get("content-disposition") ??
        'attachment; filename="quote.pdf"',
    }
    const length = upstream.headers.get("content-length")
    if (length) {
      headers["Content-Length"] = length
    }
    return new Response(upstream.body, { status: 200, headers })
  }

  if (!FORWARDED_STATUSES.has(upstream.status)) {
    await upstream.body?.cancel()
    return unavailable()
  }
  const body = await upstream.json().catch(() => null)
  if (body === null) {
    return unavailable()
  }
  return json(upstream.status, body)
}
