import { fetchQuote, fetchQuotePreview } from "@/lib/data/quotes"
import { FetchError } from "@medusajs/js-sdk"
import { notFound } from "next/navigation"
import QuoteDetails from "../../components/quote-details"

type Props = {
  params: Promise<{ id: string; countryCode: string }>
}

/**
 * The Store API answers 404 for a quote that does not exist and for a quote
 * of another buyer. Show the not found page for both (issue #168).
 */
const orNotFound = async <T,>(request: Promise<T>): Promise<T> => {
  try {
    return await request
  } catch (error) {
    if (error instanceof FetchError && error.status === 404) {
      notFound()
    }
    throw error
  }
}

export default async function QuoteDetailsPage(props: Props) {
  const params = await props.params
  const { quote } = await orNotFound(fetchQuote(params.id, {}))
  const {
    quote: { order_preview: quotePreview },
  } = await orNotFound(fetchQuotePreview(params.id, {}))

  if (!quote || !quotePreview) {
    notFound()
  }

  return (
    <QuoteDetails
      quote={quote}
      preview={quotePreview}
      countryCode={params.countryCode}
    />
  )
}
