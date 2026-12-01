"use client"

import Button from "@/modules/common/components/button"
import { Container, Heading, Text } from "@medusajs/ui"
import { useState } from "react"
import {
  downloadQuoteDocument,
  formatBytes,
  type QuoteDocumentView,
} from "./document-state"
import { useQuoteDocument } from "./use-quote-document"

type QuoteDocumentProps = {
  quoteId: string
  /** The quote number that the buyer sees, used in the file name. */
  quoteNumber?: string | number
  /** A new status, such as after a send or a rejection, reads the state again. */
  quoteStatus: string
}

/** The statuses in which the merchant can edit the draft and send again. */
const REOPENED_STATUSES = ["pending_merchant", "customer_rejected"]

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
})

const formatDate = (value: string) => {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date)
}

const revisionOf = (view: QuoteDocumentView) =>
  "revision" in view ? view.revision : undefined

/**
 * The PDF of the last revision that the merchant sent (CMPE 48A task Q4).
 * The storefront routes under `/api/quotes/:id/document` forward the
 * buyer's session to the Store API, which checks that the buyer owns the
 * quote.
 */
const QuoteDocument = ({
  quoteId,
  quoteNumber,
  quoteStatus,
}: QuoteDocumentProps) => {
  const base = `/api/quotes/${encodeURIComponent(quoteId)}/document`
  const { view, recheck } = useQuoteDocument(base, "same-origin", quoteStatus)
  const [isDownloading, setIsDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState<{
    message: string
    viewKey: string
  }>()
  const revision = revisionOf(view)
  const viewKey = `${view.kind}:${revision}`

  const download = async (documentRevision: number) => {
    setIsDownloading(true)
    setDownloadError(undefined)
    const outcome = await downloadQuoteDocument(
      `${base}/file`,
      { credentials: "same-origin" },
      quoteNumber ?? quoteId
    )
    setIsDownloading(false)
    if (outcome.ok) {
      if (outcome.revision !== documentRevision) {
        recheck()
      }
      return
    }
    setDownloadError({ message: outcome.message, viewKey })
    if (outcome.recheck) {
      recheck()
    }
  }

  return (
    <Container data-testid="quote-document" data-state={view.kind}>
      <div className="flex items-center justify-between mb-2">
        <Heading level="h3">Quote PDF</Heading>
        {revision !== undefined && (
          <Text className="txt-small text-ui-fg-subtle">
            Revision {revision}
          </Text>
        )}
      </div>

      <div className="text-sm text-ui-fg-subtle flex flex-col gap-y-2">
        <div aria-live="polite" className="flex flex-col gap-y-1">
          {view.kind === "loading" && <Text>Checking the PDF…</Text>}

          {view.kind === "not_sent" && (
            <Text>
              The PDF is available after the merchant sends the quote.
            </Text>
          )}

          {view.kind === "pending" && <Text>The PDF is being generated…</Text>}

          {view.kind === "stalled" && (
            <Text>
              The PDF is still being generated. Refresh the page later.
            </Text>
          )}

          {view.kind === "ready" && (
            <>
              <Text>
                PDF of the quote the merchant sent, {formatBytes(view.bytes)}.
              </Text>
              <Text>Generated {formatDate(view.updatedAt)}</Text>
            </>
          )}

          {view.kind === "failed" && (
            <>
              <Text>The PDF of this revision could not be generated.</Text>
              <Text className="break-words">Reason: {view.reason}</Text>
            </>
          )}

          {view.kind === "signed_out" && (
            <Text>Sign in again to see the PDF.</Text>
          )}

          {view.kind === "unavailable" && (
            <Text>The PDF is temporarily unavailable.</Text>
          )}

          {revision !== undefined &&
            REOPENED_STATUSES.includes(quoteStatus) && (
              <Text>
                The PDF shows revision {revision}. Changes after it appear when
                the merchant sends the quote again.
              </Text>
            )}
        </div>

        {view.kind === "ready" && (
          <Button
            size="small"
            variant="secondary"
            className="self-start"
            isLoading={isDownloading}
            onClick={() => download(view.revision)}
          >
            Download PDF
          </Button>
        )}

        {(view.kind === "stalled" || view.kind === "unavailable") && (
          <Button
            size="small"
            variant="secondary"
            className="self-start"
            onClick={recheck}
          >
            Check again
          </Button>
        )}

        {downloadError?.viewKey === viewKey && (
          <Text role="alert" className="text-ui-fg-error">
            {downloadError.message}
          </Text>
        )}
      </div>
    </Container>
  )
}

export default QuoteDocument
