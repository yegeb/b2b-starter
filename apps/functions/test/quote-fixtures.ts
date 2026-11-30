import type { QuoteDocumentRequestedEnvelope } from "../src/shared/contract.ts";
import type { DocumentSnapshot } from "../src/quote-document/snapshot.ts";
import { validFixture } from "./fixtures.ts";

/**
 * Quote document requests for the Q2 tests. The A3 fixture is the
 * `quote-document-requested` message: 2 x 24 EUR, total 48. The fractional
 * fixture is the Q1 case of 3 x 19.99 EUR with a 25% tax rate and 10 EUR
 * shipping, as `buildQuoteDocumentSnapshot` freezes it.
 */

export const A3_FIXTURE = validFixture("quote-document-requested")
  .envelope as QuoteDocumentRequestedEnvelope;

/** The SHA-256 of the canonical JSON of the A3 snapshot. */
export const A3_SNAPSHOT_HASH =
  "4baae73777159b966ad130c7d3d5b7bdc69729c48fb134af740a936b8449cf8f";

const taxLine = (total: string) => ({
  code: "VAT",
  description: "VAT 25%",
  rate: "25",
  total,
});

export const fractionalSnapshot = (): DocumentSnapshot => ({
  currency_code: "eur",
  display_id: 7,
  lines: [
    {
      line_id: "ordli_q2fraction",
      title: "Desk lamp",
      subtitle: "Brass",
      product_title: "Desk lamp",
      variant_title: "Brass",
      variant_sku: "LAMP-BRASS",
      quantity: "3",
      unit_price: "19.99",
      is_tax_inclusive: false,
      subtotal: "59.97",
      discount_total: "0",
      tax_total: "14.9925",
      total: "74.9625",
      tax_lines: [taxLine("14.9925")],
      adjustments: [],
    },
  ],
  shipping_methods: [
    {
      shipping_method_id: "ordsm_q2fraction",
      name: "Standard shipping",
      amount: "10",
      is_tax_inclusive: false,
      subtotal: "10",
      discount_total: "0",
      tax_total: "2.5",
      total: "12.5",
      tax_lines: [taxLine("2.5")],
      adjustments: [],
    },
  ],
  totals: {
    item_subtotal: "59.97",
    item_tax_total: "14.9925",
    item_total: "74.9625",
    shipping_subtotal: "10",
    shipping_tax_total: "2.5",
    shipping_total: "12.5",
    discount_total: "0",
    credit_line_total: "0",
    subtotal: "69.97",
    tax_total: "17.4925",
    total: "87.4625",
  },
});

/** A request for `revision` of `quoteId` with the event ID of the worker. */
export const quoteRequest = (
  quoteId: string,
  revision: number,
  snapshot: unknown = A3_FIXTURE.snapshot
): QuoteDocumentRequestedEnvelope => ({
  ...A3_FIXTURE,
  event_id: `quote-${quoteId}-sent-r${revision}`,
  quote_id: quoteId,
  revision,
  snapshot: structuredClone(snapshot) as Record<string, unknown>,
});
