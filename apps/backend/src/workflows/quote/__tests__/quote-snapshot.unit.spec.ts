import { createHash } from "node:crypto";
import {
  assertQuoteDocumentSnapshot,
  buildQuoteDocumentSnapshot,
  canonicalJson,
  quoteSnapshotHash,
  toDecimalString,
} from "../../../modules/quote/snapshot";
import { quoteFixtureSnapshot } from "../../publication/__tests__/event-fixtures";

const raw = (value: string) => ({ value, precision: 20 });

/**
 * An order change preview as `previewOrderChange` returns it for the
 * fractional fixture of task Q1: 3 x 19.99 EUR, 25% tax and 10 EUR shipping.
 * The JavaScript numbers carry the binary rounding of a float, and the raw
 * values carry the exact decimals.
 */
const previewFixture = () => ({
  id: "order_q1",
  email: "buyer@example.test",
  version: 1,
  summary: { current_order_total: 87.4625 },
  items: [
    {
      id: "ordli_02",
      title: "Desk lamp",
      subtitle: "Brass",
      product_title: "Desk lamp",
      variant_title: "Brass",
      variant_sku: null,
      thumbnail: "https://images.example.test/lamp.png",
      metadata: { cost_price: "4" },
      quantity: 1,
      raw_quantity: raw("1"),
      unit_price: 0.30000000000000004,
      raw_unit_price: raw("0.3"),
      is_tax_inclusive: false,
      subtotal: 0.3,
      raw_subtotal: raw("0.3"),
      discount_total: 0,
      raw_discount_total: raw("0"),
      tax_total: 0.075,
      raw_tax_total: raw("0.075"),
      total: 0.375,
      raw_total: raw("0.375"),
      tax_lines: [
        { code: "VAT", description: "VAT", rate: 25, raw_rate: raw("25"), total: 0.075, raw_total: raw("0.075") },
      ],
      adjustments: [],
      actions: [{ action: "ITEM_ADD", internal_note: "internal only" }],
    },
    {
      id: "ordli_01",
      title: "1080p HD Pro Webcam",
      subtitle: "Webcam Black",
      product_title: "1080p HD Pro Webcam",
      variant_title: "Webcam Black",
      variant_sku: "WEBCAM-BLACK",
      quantity: 3,
      raw_quantity: raw("3"),
      unit_price: 19.99,
      raw_unit_price: raw("19.99"),
      is_tax_inclusive: false,
      subtotal: 59.97,
      raw_subtotal: raw("59.97"),
      discount_total: 2,
      raw_discount_total: raw("2.00"),
      tax_total: 14.4925,
      raw_tax_total: raw("14.4925"),
      total: 72.4625,
      raw_total: raw("72.4625"),
      tax_lines: [
        { code: "VAT", description: "VAT", rate: 25, raw_rate: raw("25"), total: 14.4925, raw_total: raw("14.4925") },
      ],
      adjustments: [
        { code: "SPRING", description: null, amount: 2, raw_amount: raw("2") },
      ],
    },
  ],
  shipping_methods: [
    {
      id: "ordsm_01",
      name: "Express Shipping",
      amount: 10,
      raw_amount: raw("10"),
      is_tax_inclusive: false,
      subtotal: 10,
      raw_subtotal: raw("10"),
      discount_total: 0,
      raw_discount_total: raw("0"),
      tax_total: 2.5,
      raw_tax_total: raw("2.5"),
      total: 12.5,
      raw_total: raw("12.5"),
      tax_lines: [
        { code: "VAT", description: "VAT", rate: 25, raw_rate: raw("25"), total: 2.5, raw_total: raw("2.5") },
      ],
      adjustments: [],
      metadata: { carrier_account: "internal" },
    },
  ],
  item_subtotal: 60.27,
  raw_item_subtotal: raw("60.27"),
  item_tax_total: 14.5675,
  raw_item_tax_total: raw("14.5675"),
  item_total: 72.8375,
  raw_item_total: raw("72.8375"),
  shipping_subtotal: 10,
  raw_shipping_subtotal: raw("10"),
  shipping_tax_total: 2.5,
  raw_shipping_tax_total: raw("2.5"),
  shipping_total: 12.5,
  raw_shipping_total: raw("12.5"),
  discount_total: 2,
  raw_discount_total: raw("2"),
  credit_line_total: 0,
  raw_credit_line_total: raw("0"),
  subtotal: 70.27,
  raw_subtotal: raw("70.27"),
  tax_total: 17.0675,
  raw_tax_total: raw("17.0675"),
  total: 85.3375,
  raw_total: raw("85.3375"),
});

const order = { currency_code: "EUR", display_id: 12 };

describe("quote document snapshot (Q1)", () => {
  it("freezes the buyer-visible fields as exact decimals in a stable order", () => {
    const snapshot = buildQuoteDocumentSnapshot({
      order,
      preview: previewFixture(),
    });

    expect(snapshot).toEqual({
      currency_code: "eur",
      display_id: 12,
      lines: [
        {
          line_id: "ordli_01",
          title: "1080p HD Pro Webcam",
          subtitle: "Webcam Black",
          product_title: "1080p HD Pro Webcam",
          variant_title: "Webcam Black",
          variant_sku: "WEBCAM-BLACK",
          quantity: "3",
          unit_price: "19.99",
          is_tax_inclusive: false,
          subtotal: "59.97",
          discount_total: "2",
          tax_total: "14.4925",
          total: "72.4625",
          tax_lines: [
            { code: "VAT", description: "VAT", rate: "25", total: "14.4925" },
          ],
          adjustments: [{ code: "SPRING", description: null, amount: "2" }],
        },
        {
          line_id: "ordli_02",
          title: "Desk lamp",
          subtitle: "Brass",
          product_title: "Desk lamp",
          variant_title: "Brass",
          variant_sku: null,
          quantity: "1",
          // The raw value, not the binary float 0.30000000000000004.
          unit_price: "0.3",
          is_tax_inclusive: false,
          subtotal: "0.3",
          discount_total: "0",
          tax_total: "0.075",
          total: "0.375",
          tax_lines: [
            { code: "VAT", description: "VAT", rate: "25", total: "0.075" },
          ],
          adjustments: [],
        },
      ],
      shipping_methods: [
        {
          shipping_method_id: "ordsm_01",
          name: "Express Shipping",
          amount: "10",
          is_tax_inclusive: false,
          subtotal: "10",
          discount_total: "0",
          tax_total: "2.5",
          total: "12.5",
          tax_lines: [
            { code: "VAT", description: "VAT", rate: "25", total: "2.5" },
          ],
          adjustments: [],
        },
      ],
      totals: {
        item_subtotal: "60.27",
        item_tax_total: "14.5675",
        item_total: "72.8375",
        shipping_subtotal: "10",
        shipping_tax_total: "2.5",
        shipping_total: "12.5",
        discount_total: "2",
        credit_line_total: "0",
        subtotal: "70.27",
        tax_total: "17.0675",
        total: "85.3375",
      },
    });

    const text = JSON.stringify(snapshot);
    for (const excluded of [
      "buyer@example.test",
      "internal only",
      "cost_price",
      "carrier_account",
      "images.example.test",
    ]) {
      expect(text).not.toContain(excluded);
    }
  });

  it("gives the same snapshot and hash for any order of lines, tax lines and keys", () => {
    const forward = previewFixture();
    const reversed = previewFixture();
    reversed.items.reverse();
    // The webcam line is first after the reversal and second before it.
    reversed.items[0].tax_lines.push({
      code: "ECO",
      description: "Eco fee",
      rate: 1,
      raw_rate: raw("1"),
      total: 0.5997,
      raw_total: raw("0.5997"),
    });
    forward.items[1].tax_lines.unshift({
      code: "ECO",
      description: "Eco fee",
      rate: 1,
      raw_rate: raw("1"),
      total: 0.5997,
      raw_total: raw("0.5997"),
    });

    const a = buildQuoteDocumentSnapshot({ order, preview: forward });
    const b = buildQuoteDocumentSnapshot({ order, preview: reversed });
    expect(b).toEqual(a);
    expect(quoteSnapshotHash(b)).toBe(quoteSnapshotHash(a));

    // PostgreSQL jsonb returns the keys in another order.
    const reordered = JSON.parse(
      JSON.stringify(a, Object.keys(a).sort().reverse())
    );
    const reorderedDeep = JSON.parse(JSON.stringify(a));
    reorderedDeep.lines = reorderedDeep.lines.map((line: object) =>
      Object.fromEntries(Object.entries(line).reverse())
    );
    expect(canonicalJson(reorderedDeep)).toBe(canonicalJson(a));
    expect(Object.keys(reordered)).not.toEqual(Object.keys(a));
    expect(quoteSnapshotHash(reorderedDeep)).toBe(
      createHash("sha256").update(canonicalJson(a), "utf8").digest("hex")
    );
  });

  it("changes the hash when a frozen amount changes", () => {
    const changed = previewFixture();
    changed.items[1].raw_unit_price = raw("19.98");
    expect(
      quoteSnapshotHash(buildQuoteDocumentSnapshot({ order, preview: changed }))
    ).not.toBe(
      quoteSnapshotHash(
        buildQuoteDocumentSnapshot({ order, preview: previewFixture() })
      )
    );
  });

  it("writes plain decimals without exponent, trailing zeros or a negative zero", () => {
    expect(toDecimalString(raw("24.00"), "x")).toBe("24");
    expect(toDecimalString(raw("0.0000001"), "x")).toBe("0.0000001");
    expect(toDecimalString(raw("1e21"), "x")).toBe("1000000000000000000000");
    expect(toDecimalString(raw("-0"), "x")).toBe("0");
    expect(toDecimalString(19.99, "x")).toBe("19.99");
    expect(canonicalJson({ b: 1, a: [{ d: null, c: "x" }] })).toBe(
      '{"a":[{"c":"x","d":null}],"b":1}'
    );
  });

  it("refuses a preview without an amount instead of freezing zero", () => {
    const preview = previewFixture();
    delete (preview.items[0] as Record<string, unknown>).raw_total;
    delete (preview.items[0] as Record<string, unknown>).total;
    expect(() => buildQuoteDocumentSnapshot({ order, preview })).toThrow(
      "The quote preview has no valid items[0].total"
    );
    expect(() =>
      buildQuoteDocumentSnapshot({
        order: { currency_code: "eur", display_id: null },
        preview: previewFixture(),
      })
    ).toThrow("The quote preview has no valid draft order.display_id");
    expect(() =>
      buildQuoteDocumentSnapshot({
        order: { currency_code: "", display_id: 1 },
        preview: previewFixture(),
      })
    ).toThrow("The quote preview has no valid draft order.currency_code");
  });

  it("checks the version 1 shape before the quote module freezes it", () => {
    const snapshot = buildQuoteDocumentSnapshot({
      order,
      preview: previewFixture(),
    });
    expect(assertQuoteDocumentSnapshot(snapshot)).toBe(snapshot);
    for (const broken of [
      { ...snapshot, currency_code: "EUR" },
      { ...snapshot, totals: { ...snapshot.totals, total: 85.3375 } },
      { ...snapshot, lines: [{ ...snapshot.lines[0], quantity: "three" }] },
      { ...snapshot, display_id: "12" },
    ]) {
      expect(() => assertQuoteDocumentSnapshot(broken as never)).toThrow(
        "The quote snapshot does not have the version 1 shape"
      );
    }
  });

  it("gives the fixture snapshot the hash that the PDF function computes", () => {
    // apps/functions/src/quote-document/quote-document.test.ts asserts the
    // same digest, so the producer and the function hash alike.
    expect(quoteSnapshotHash(quoteFixtureSnapshot())).toBe(
      "4baae73777159b966ad130c7d3d5b7bdc69729c48fb134af740a936b8449cf8f"
    );
  });
});
