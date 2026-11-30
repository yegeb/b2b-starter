import { createHash } from "node:crypto";
import { MathBN, MedusaError } from "@medusajs/framework/utils";
import type {
  QuoteDocumentAdjustment,
  QuoteDocumentDecimal,
  QuoteDocumentLine,
  QuoteDocumentShippingMethod,
  QuoteDocumentSnapshot,
  QuoteDocumentTaxLine,
  QuoteDocumentTotals,
} from "../publication/envelopes";

/**
 * The buyer-visible snapshot of a quote's draft order (CMPE 48A task Q1).
 *
 * The merchant preview and the merchant send build the snapshot from the same
 * order change preview that `previewOrderChange` returns for the Admin and the
 * Store. The draft order supplies the currency and the display ID, because the
 * preview has no currency code.
 *
 * Money rules:
 *
 * - Every amount, quantity and rate is the exact decimal that Medusa stores or
 *   computes, as a string in plain notation. The `raw_*` value of a field is
 *   read before the number, so no binary floating point rounding occurs.
 * - Money is in the major units of the draft order currency. `"24"` is 24.00
 *   EUR, and a computed tax such as `"14.9925"` keeps all its digits.
 * - The snapshot does not round. A renderer rounds for display with the
 *   decimal digits of the currency.
 *
 * The snapshot holds only the fields in `QuoteDocumentSnapshot`. It omits
 * customer details, addresses, internal notes, order change actions, metadata
 * and image URLs.
 */

type Source = Record<string, unknown>;

/** The preview and draft order fields that the snapshot reads. */
export type QuoteSnapshotSource = {
  order: { currency_code: unknown; display_id: unknown };
  preview: Source & { items?: unknown; shipping_methods?: unknown };
};

const missing = (where: string) =>
  new MedusaError(
    MedusaError.Types.UNEXPECTED_STATE,
    `The quote preview has no valid ${where}`
  );

const asSource = (value: unknown, where: string): Source => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw missing(where);
  }
  return value as Source;
};

const asList = (value: unknown, where: string): Source[] => {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw missing(where);
  }
  return value.map((entry, index) => asSource(entry, `${where}[${index}]`));
};

const text = (source: Source, field: string, where: string): string => {
  const value = source[field];
  if (typeof value !== "string" || !value) {
    throw missing(`${where}.${field}`);
  }
  return value;
};

const optionalText = (source: Source, field: string): string | null => {
  const value = source[field];
  return typeof value === "string" && value ? value : null;
};

/** Plain notation without exponent, trailing zeros or a negative zero. */
export const toDecimalString = (
  value: unknown,
  where: string
): QuoteDocumentDecimal => {
  if (value === undefined || value === null || value === "") {
    throw missing(where);
  }
  const number = MathBN.convert(value as Parameters<typeof MathBN.convert>[0]);
  if (!number.isFinite()) {
    throw missing(where);
  }
  return number.isZero() ? "0" : number.toFixed();
};

/** The exact decimal of `field`, from `raw_<field>` when Medusa provides it. */
const decimal = (
  source: Source,
  field: string,
  where: string
): QuoteDocumentDecimal =>
  toDecimalString(source[`raw_${field}`] ?? source[field], `${where}.${field}`);

const byCanonicalJson = <T>(entries: T[]): T[] =>
  [...entries].sort((a, b) => {
    const left = canonicalJson(a);
    const right = canonicalJson(b);
    return left < right ? -1 : left > right ? 1 : 0;
  });

const byId =
  <T>(id: (entry: T) => string) =>
  (a: T, b: T) =>
    id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0;

const taxLines = (value: unknown, where: string): QuoteDocumentTaxLine[] =>
  byCanonicalJson(
    asList(value, where).map((line, index) => ({
      code: optionalText(line, "code"),
      description: optionalText(line, "description"),
      rate: decimal(line, "rate", `${where}[${index}]`),
      total: decimal(line, "total", `${where}[${index}]`),
    }))
  );

const adjustments = (
  value: unknown,
  where: string
): QuoteDocumentAdjustment[] =>
  byCanonicalJson(
    asList(value, where).map((adjustment, index) => ({
      code: optionalText(adjustment, "code"),
      description: optionalText(adjustment, "description"),
      amount: decimal(adjustment, "amount", `${where}[${index}]`),
    }))
  );

const line = (item: Source, index: number): QuoteDocumentLine => {
  const where = `items[${index}]`;
  return {
    line_id: text(item, "id", where),
    title: text(item, "title", where),
    subtitle: optionalText(item, "subtitle"),
    product_title: optionalText(item, "product_title"),
    variant_title: optionalText(item, "variant_title"),
    variant_sku: optionalText(item, "variant_sku"),
    quantity: decimal(item, "quantity", where),
    unit_price: decimal(item, "unit_price", where),
    is_tax_inclusive: item.is_tax_inclusive === true,
    subtotal: decimal(item, "subtotal", where),
    discount_total: decimal(item, "discount_total", where),
    tax_total: decimal(item, "tax_total", where),
    total: decimal(item, "total", where),
    tax_lines: taxLines(item.tax_lines, `${where}.tax_lines`),
    adjustments: adjustments(item.adjustments, `${where}.adjustments`),
  };
};

const shippingMethod = (
  method: Source,
  index: number
): QuoteDocumentShippingMethod => {
  const where = `shipping_methods[${index}]`;
  return {
    shipping_method_id: text(method, "id", where),
    name: text(method, "name", where),
    amount: decimal(method, "amount", where),
    is_tax_inclusive: method.is_tax_inclusive === true,
    subtotal: decimal(method, "subtotal", where),
    discount_total: decimal(method, "discount_total", where),
    tax_total: decimal(method, "tax_total", where),
    total: decimal(method, "total", where),
    tax_lines: taxLines(method.tax_lines, `${where}.tax_lines`),
    adjustments: adjustments(method.adjustments, `${where}.adjustments`),
  };
};

/** The order totals that the snapshot freezes. */
export const QUOTE_DOCUMENT_TOTAL_FIELDS: (keyof QuoteDocumentTotals)[] = [
  "item_subtotal",
  "item_tax_total",
  "item_total",
  "shipping_subtotal",
  "shipping_tax_total",
  "shipping_total",
  "discount_total",
  "credit_line_total",
  "subtotal",
  "tax_total",
  "total",
];

/** Build the snapshot of one quote draft from its order change preview. */
export const buildQuoteDocumentSnapshot = ({
  order,
  preview,
}: QuoteSnapshotSource): QuoteDocumentSnapshot => {
  const draft = asSource(order, "draft order");
  const currency = text(draft, "currency_code", "draft order");
  const displayId = Number(draft.display_id);
  if (!Number.isSafeInteger(displayId) || displayId < 1) {
    throw missing("draft order.display_id");
  }
  const source = asSource(preview, "preview");
  return {
    currency_code: currency.toLowerCase(),
    display_id: displayId,
    lines: asList(source.items, "items")
      .map(line)
      .sort(byId((entry) => entry.line_id)),
    shipping_methods: asList(source.shipping_methods, "shipping_methods")
      .map(shippingMethod)
      .sort(byId((entry) => entry.shipping_method_id)),
    totals: Object.fromEntries(
      QUOTE_DOCUMENT_TOTAL_FIELDS.map((field) => [
        field,
        decimal(source, field, "preview"),
      ])
    ) as QuoteDocumentTotals,
  };
};

/**
 * JSON with the keys of every object sorted in JavaScript's default order
 * (UTF-16 code units, the same as code points for the ASCII keys of the
 * snapshot) and no white space. PostgreSQL `jsonb` reorders keys, so the hash
 * of a snapshot uses this form, not the stored text.
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Source)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`;
};

/** The SHA-256 hex digest of the canonical JSON of a snapshot. */
export const quoteSnapshotHash = (snapshot: QuoteDocumentSnapshot): string =>
  createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex");

const isDecimal = (value: unknown) =>
  typeof value === "string" && /^-?\d+(\.\d+)?$/.test(value);

/**
 * Check the top-level shape of a snapshot before the quote module freezes it.
 * The builder above is the only producer, so a failure is a programming error.
 */
export const assertQuoteDocumentSnapshot = (
  snapshot: QuoteDocumentSnapshot
): QuoteDocumentSnapshot => {
  const totals = (snapshot as Partial<QuoteDocumentSnapshot>)?.totals;
  const valid =
    !!snapshot &&
    typeof snapshot.currency_code === "string" &&
    /^[a-z]{3}$/.test(snapshot.currency_code) &&
    Number.isSafeInteger(snapshot.display_id) &&
    Array.isArray(snapshot.lines) &&
    Array.isArray(snapshot.shipping_methods) &&
    !!totals &&
    QUOTE_DOCUMENT_TOTAL_FIELDS.every((field) => isDecimal(totals[field])) &&
    snapshot.lines.every(
      (entry) =>
        typeof entry.line_id === "string" &&
        isDecimal(entry.quantity) &&
        isDecimal(entry.unit_price) &&
        isDecimal(entry.total)
    );
  if (!valid) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "The quote snapshot does not have the version 1 shape"
    );
  }
  return snapshot;
};
