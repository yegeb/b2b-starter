import { createHash } from "node:crypto";

/**
 * The version 1 quote snapshot as the PDF function reads it (CMPE 48A task
 * Q2). Task Q1 freezes it at merchant send and documents it in
 * docs/project/implementation-plan/05-documents.md. The producer is
 * `buildQuoteDocumentSnapshot` in `apps/backend/src/modules/quote/snapshot.ts`.
 *
 * Every amount, quantity and rate is an exact decimal string in plain
 * notation. Money is in the major units of the snapshot currency. The
 * renderer rounds an amount only for display.
 */

/** An exact decimal, for example `"24"`, `"19.99"` or `"-14.9925"`. */
export type Decimal = string;

export type DocumentTaxLine = {
  code: string | null;
  description: string | null;
  rate: Decimal;
  total: Decimal;
};

export type DocumentAdjustment = {
  code: string | null;
  description: string | null;
  amount: Decimal;
};

export type DocumentLine = {
  line_id: string;
  title: string;
  subtitle: string | null;
  product_title: string | null;
  variant_title: string | null;
  variant_sku: string | null;
  quantity: Decimal;
  unit_price: Decimal;
  is_tax_inclusive: boolean;
  subtotal: Decimal;
  discount_total: Decimal;
  tax_total: Decimal;
  total: Decimal;
  tax_lines: DocumentTaxLine[];
  adjustments: DocumentAdjustment[];
};

export type DocumentShippingMethod = {
  shipping_method_id: string;
  name: string;
  amount: Decimal;
  is_tax_inclusive: boolean;
  subtotal: Decimal;
  discount_total: Decimal;
  tax_total: Decimal;
  total: Decimal;
  tax_lines: DocumentTaxLine[];
  adjustments: DocumentAdjustment[];
};

export const TOTAL_FIELDS = [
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
] as const;

export type DocumentTotals = Record<(typeof TOTAL_FIELDS)[number], Decimal>;

export type DocumentSnapshot = {
  /** The ISO 4217 code of the draft order currency, in lower case. */
  currency_code: string;
  /** The draft order number that the buyer sees as the quote number. */
  display_id: number;
  lines: DocumentLine[];
  shipping_methods: DocumentShippingMethod[];
  totals: DocumentTotals;
};

type Value = Record<string, unknown>;

/**
 * At most 30 integer and 30 fraction digits. Medusa stores 20 significant
 * digits, so a longer number is not a Medusa amount.
 */
const DECIMAL = /^-?\d{1,30}(\.\d{1,30})?$/;
const CURRENCY = /^[a-z]{3}$/;

const isObject = (value: unknown): value is Value =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The paths of the fields that are missing or invalid, for example
 * `lines[0].quantity`. The paths hold field names and indexes only, never
 * field content, so they are safe in logs and status objects.
 */
export const invalidSnapshotFields = (value: unknown): string[] => {
  const invalid: string[] = [];
  if (!isObject(value)) return ["snapshot"];

  const decimal = (source: Value, field: string, path: string) => {
    if (typeof source[field] !== "string" || !DECIMAL.test(source[field])) {
      invalid.push(`${path}${field}`);
    }
  };
  const text = (source: Value, field: string, path: string) => {
    if (typeof source[field] !== "string" || !source[field]) {
      invalid.push(`${path}${field}`);
    }
  };
  const optionalText = (source: Value, field: string, path: string) => {
    if (source[field] !== null && typeof source[field] !== "string") {
      invalid.push(`${path}${field}`);
    }
  };
  const flag = (source: Value, field: string, path: string) => {
    if (typeof source[field] !== "boolean") invalid.push(`${path}${field}`);
  };
  const list = (
    source: Value,
    field: string,
    path: string,
    check: (entry: Value, path: string) => void
  ) => {
    const entries = source[field];
    if (!Array.isArray(entries)) {
      invalid.push(`${path}${field}`);
      return;
    }
    entries.forEach((entry, index) => {
      const entryPath = `${path}${field}[${index}]`;
      if (isObject(entry)) {
        check(entry, `${entryPath}.`);
      } else {
        invalid.push(entryPath);
      }
    });
  };
  const taxLine = (entry: Value, path: string) => {
    optionalText(entry, "code", path);
    optionalText(entry, "description", path);
    decimal(entry, "rate", path);
    decimal(entry, "total", path);
  };
  const adjustment = (entry: Value, path: string) => {
    optionalText(entry, "code", path);
    optionalText(entry, "description", path);
    decimal(entry, "amount", path);
  };
  const amounts = (entry: Value, path: string) => {
    flag(entry, "is_tax_inclusive", path);
    for (const field of ["subtotal", "discount_total", "tax_total", "total"]) {
      decimal(entry, field, path);
    }
    list(entry, "tax_lines", path, taxLine);
    list(entry, "adjustments", path, adjustment);
  };

  if (typeof value.currency_code !== "string" || !CURRENCY.test(value.currency_code)) {
    invalid.push("currency_code");
  }
  if (!Number.isSafeInteger(value.display_id) || (value.display_id as number) < 1) {
    invalid.push("display_id");
  }
  list(value, "lines", "", (line, path) => {
    text(line, "line_id", path);
    text(line, "title", path);
    for (const field of ["subtitle", "product_title", "variant_title", "variant_sku"]) {
      optionalText(line, field, path);
    }
    decimal(line, "quantity", path);
    decimal(line, "unit_price", path);
    amounts(line, path);
  });
  list(value, "shipping_methods", "", (method, path) => {
    text(method, "shipping_method_id", path);
    text(method, "name", path);
    decimal(method, "amount", path);
    amounts(method, path);
  });
  if (isObject(value.totals)) {
    for (const field of TOTAL_FIELDS) decimal(value.totals, field, "totals.");
  } else {
    invalid.push("totals");
  }
  return invalid;
};

export const isDocumentSnapshot = (value: unknown): value is DocumentSnapshot =>
  invalidSnapshotFields(value).length === 0;

/**
 * JSON with the keys of every object sorted in JavaScript's default order and
 * no white space. It is the same function as `canonicalJson` of the producer,
 * so the hash below equals the `snapshot_hash` of the sent revision.
 */
export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const entries = Object.entries(value as Value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`;
};

/** The SHA-256 hex digest of the canonical JSON of a snapshot. */
export const snapshotHash = (snapshot: unknown): string =>
  createHash("sha256").update(canonicalJson(snapshot), "utf8").digest("hex");
