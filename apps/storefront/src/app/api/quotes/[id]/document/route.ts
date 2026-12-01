import { forwardQuoteDocument } from "@/lib/util/quote-document-proxy"

/** The state of the buyer's quote PDF (CMPE 48A task Q4). */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params
  return forwardQuoteDocument(id, "status")
}
