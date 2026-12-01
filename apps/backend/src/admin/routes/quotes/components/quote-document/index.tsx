import { Button, Container, Heading, Text } from "@medusajs/ui";
import { useState } from "react";
import {
  downloadQuoteDocument,
  formatBytes,
  type QuoteDocumentView,
} from "./document-state";
import { useQuoteDocument } from "./use-quote-document";

type QuoteDocumentProps = {
  quoteId: string;
  /** The quote number that the buyer sees, used in the file name. */
  quoteNumber?: string | number;
  quoteStatus: string;
};

/** The statuses in which the merchant can edit the draft and send again. */
const REOPENED_STATUSES = ["pending_merchant", "customer_rejected"];

const dateFormat = new Intl.DateTimeFormat("en-US", {
  dateStyle: "medium",
  timeStyle: "short",
});

const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : dateFormat.format(date);
};

const revisionOf = (view: QuoteDocumentView) =>
  "revision" in view ? view.revision : undefined;

/**
 * The PDF of the last revision that the merchant sent (CMPE 48A task Q4).
 * The Admin document routes check the merchant session and select the
 * revision on the server.
 */
export const QuoteDocument = ({
  quoteId,
  quoteNumber,
  quoteStatus,
}: QuoteDocumentProps) => {
  const base = `/admin/quotes/${encodeURIComponent(quoteId)}/document`;
  const { view, recheck } = useQuoteDocument(base, "include", quoteStatus);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<{
    message: string;
    viewKey: string;
  }>();
  const revision = revisionOf(view);
  const viewKey = `${view.kind}:${revision}`;

  const download = async (documentRevision: number) => {
    setIsDownloading(true);
    setDownloadError(undefined);
    const outcome = await downloadQuoteDocument(
      `${base}/file`,
      { credentials: "include" },
      quoteNumber ?? quoteId
    );
    setIsDownloading(false);
    if (outcome.ok) {
      if (outcome.revision !== documentRevision) {
        recheck();
      }
      return;
    }
    setDownloadError({ message: outcome.message, viewKey });
    if (outcome.recheck) {
      recheck();
    }
  };

  return (
    <Container
      className="divide-y p-0"
      data-testid="quote-document"
      data-state={view.kind}
    >
      <div className="flex items-center justify-between px-6 py-4">
        <Heading level="h2">Quote PDF</Heading>
        {revision !== undefined && (
          <Text size="small" leading="compact" className="text-ui-fg-subtle">
            Revision {revision}
          </Text>
        )}
      </div>

      <div className="text-ui-fg-subtle flex flex-col gap-y-3 px-6 py-4">
        <div aria-live="polite" className="flex flex-col gap-y-1">
          {view.kind === "loading" && (
            <Text size="small">Checking the PDF…</Text>
          )}

          {view.kind === "not_sent" && (
            <Text size="small">
              The PDF is generated when you send the quote.
            </Text>
          )}

          {view.kind === "pending" && (
            <Text size="small">The PDF is being generated…</Text>
          )}

          {view.kind === "stalled" && (
            <Text size="small">
              The PDF is still being generated. Refresh the page later.
            </Text>
          )}

          {view.kind === "ready" && (
            <>
              <Text size="small">
                PDF of the sent quote, {formatBytes(view.bytes)}.
              </Text>
              <Text size="small">Generated {formatDate(view.updatedAt)}</Text>
            </>
          )}

          {view.kind === "failed" && (
            <>
              <Text size="small">
                The PDF of this revision could not be generated.
              </Text>
              <Text size="small" className="break-words">
                Reason: {view.reason}
              </Text>
            </>
          )}

          {view.kind === "signed_out" && (
            <Text size="small">Sign in again to see the PDF.</Text>
          )}

          {view.kind === "unavailable" && (
            <Text size="small">The PDF is temporarily unavailable.</Text>
          )}

          {revision !== undefined &&
            REOPENED_STATUSES.includes(quoteStatus) && (
              <Text size="small">
                Changes after revision {revision} are not in the PDF until you
                send the quote again.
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
          <Text size="small" role="alert" className="text-ui-fg-error">
            {downloadError.message}
          </Text>
        )}
      </div>
    </Container>
  );
};
