import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import PDFDocument from "pdfkit";
import type { Decimal, DocumentSnapshot } from "./snapshot.ts";

/**
 * The quote PDF (CMPE 48A task Q2). The renderer reads only the frozen
 * snapshot and the IDs of the request, never application data.
 *
 * The same request always gives the same bytes: the document dates are the
 * send time, and PDFKit derives the file ID and the font subset names from
 * them and the content. A4, DejaVu Sans, which covers Latin, Greek and
 * Cyrillic text such as Turkish product titles.
 */

const require = createRequire(import.meta.url);
// Read at start, so a missing font stops the function before any delivery.
const REGULAR = readFileSync(require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans.ttf"));
const BOLD = readFileSync(require.resolve("dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf"));

export type QuoteDocumentInput = {
  quoteId: string;
  revision: number;
  /** The send time, the `occurred_at` of the request. */
  sentAt: string;
  snapshot: DocumentSnapshot;
};

const formatters = new Map<string, Intl.NumberFormat>();

/** The decimal digits of a currency, for example 2 for EUR and 0 for JPY. */
const currencyDigits = (currency: string) =>
  new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits ?? 2;

/**
 * An exact decimal string rounded half away from zero to the decimal digits
 * of the currency, with thousands separators. `Intl.NumberFormat` reads a
 * string as an exact decimal, so no binary floating point rounding occurs:
 * `"1.005"` EUR is `"1.01"`. A value that rounds to zero has no minus sign.
 */
export const formatAmount = (amount: Decimal, currency: string): string => {
  const code = currency.toUpperCase();
  let formatter = formatters.get(code);
  if (!formatter) {
    const digits = currencyDigits(code);
    formatter = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
      roundingMode: "halfExpand",
      signDisplay: "negative",
    });
    formatters.set(code, formatter);
  }
  return formatter.format(amount as Intl.StringNumericLiteral);
};

const quantityFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 30,
  signDisplay: "negative",
});

/** A quantity with all its digits, for example `"1,000"` or `"1.5"`. */
export const formatQuantity = (quantity: Decimal): string =>
  quantityFormat.format(quantity as Intl.StringNumericLiteral);

const isZero = (value: Decimal) => /^-?0+(\.0+)?$/.test(value);

const negated = (value: Decimal) =>
  isZero(value) ? value : value.startsWith("-") ? value.slice(1) : `-${value}`;

/** Text without control characters, which no font can show. */
const printable = (text: string) =>
  text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g, " ");

const sentLabel = (sentAt: string) => {
  const time = new Date(sentAt);
  return Number.isNaN(time.getTime())
    ? sentAt
    : `${time.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

const PAGE = { margin: 50, width: 595.28, height: 841.89 };
const CONTENT_WIDTH = PAGE.width - 2 * PAGE.margin;
/** Item, Quantity, Unit price, Tax and Total. The item column wraps. */
const COLUMNS = [
  { x: PAGE.margin, width: 205, align: "left" },
  { x: PAGE.margin + 205, width: 60, align: "right" },
  { x: PAGE.margin + 265, width: 80, align: "right" },
  { x: PAGE.margin + 345, width: 70, align: "right" },
  { x: PAGE.margin + 415, width: 80, align: "right" },
] as const;
const GRAY = "#555555";

export const renderQuotePdf = async (input: QuoteDocumentInput): Promise<Buffer> => {
  const { snapshot } = input;
  const currency = snapshot.currency_code.toUpperCase();
  const money = (value: Decimal) => formatAmount(value, currency);
  const title = `Quote #${snapshot.display_id}`;
  const sent = new Date(input.sentAt);
  const date = Number.isNaN(sent.getTime()) ? new Date(0) : sent;

  const doc = new PDFDocument({
    size: "A4",
    margin: PAGE.margin,
    bufferPages: true,
    info: {
      Title: `${title} revision ${input.revision}`,
      Subject: `Quote ${input.quoteId} revision ${input.revision}`,
      Producer: "B2B starter quote documents",
      Creator: "B2B starter quote documents",
      CreationDate: date,
      ModDate: date,
    },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });
  doc.registerFont("regular", REGULAR);
  doc.registerFont("bold", BOLD);

  const bottom = () => doc.page.height - doc.page.margins.bottom;
  /** Starts a new page unless `height` points fit on this one. */
  const reserve = (height: number) => {
    if (doc.y + height > bottom()) doc.addPage();
  };
  /** One table row: the cells after the first are a single line each. */
  const row = (cells: string[], font: "regular" | "bold", size: number) => {
    doc.font(font).fontSize(size).fillColor("black");
    reserve(doc.currentLineHeight(true) * 2);
    const top = doc.y;
    cells.slice(1).forEach((cell, index) => {
      const column = COLUMNS[index + 1]!;
      doc.text(cell, column.x, top, { width: column.width, align: column.align, lineBreak: false });
    });
    // The item text can wrap and continue on the next page.
    doc.text(cells[0] ?? "", COLUMNS[0].x, top, { width: COLUMNS[0].width });
  };
  const detail = (text: string) => {
    doc.font("regular").fontSize(8).fillColor(GRAY);
    doc.text(printable(text), COLUMNS[0].x, doc.y, { width: COLUMNS[0].width });
    doc.fillColor("black");
  };
  const rule = () => {
    reserve(8);
    doc.moveTo(PAGE.margin, doc.y + 2).lineTo(PAGE.margin + CONTENT_WIDTH, doc.y + 2)
      .lineWidth(0.5).strokeColor("#999999").stroke();
    doc.y += 6;
  };

  doc.font("bold").fontSize(20).text(title);
  doc.moveDown(0.3);
  doc.font("regular").fontSize(10);
  doc.text(`Revision ${input.revision}`);
  doc.text(`Reference ${input.quoteId}`);
  doc.text(`Sent ${sentLabel(input.sentAt)}`);
  doc.text(`Currency ${currency}`);
  doc.moveDown();

  row(["Item", "Quantity", "Unit price", "Tax", "Total"], "bold", 9);
  rule();
  if (!snapshot.lines.length) {
    detail("The quote has no items.");
  }
  for (const line of snapshot.lines) {
    row(
      [
        printable(line.title),
        formatQuantity(line.quantity),
        money(line.unit_price),
        money(line.tax_total),
        money(line.total),
      ],
      "regular",
      10
    );
    const details = [
      line.variant_title ?? line.subtitle,
      line.variant_sku ? `SKU ${line.variant_sku}` : null,
      line.is_tax_inclusive ? "Price includes tax" : null,
      isZero(line.discount_total) ? null : `Discount ${money(negated(line.discount_total))}`,
    ].filter((part): part is string => !!part);
    if (details.length) detail(details.join(" · "));
    doc.moveDown(0.4);
  }
  for (const method of snapshot.shipping_methods) {
    row(
      [
        `Shipping: ${printable(method.name)}`,
        "",
        money(method.amount),
        money(method.tax_total),
        money(method.total),
      ],
      "regular",
      10
    );
    if (!isZero(method.discount_total)) {
      detail(`Discount ${money(negated(method.discount_total))}`);
    }
    doc.moveDown(0.4);
  }
  rule();

  const totals: [string, Decimal][] = [
    ["Items subtotal", snapshot.totals.item_subtotal],
    ["Shipping", snapshot.totals.shipping_subtotal],
    ...(isZero(snapshot.totals.discount_total)
      ? []
      : [["Discount", negated(snapshot.totals.discount_total)] as [string, Decimal]]),
    ...(isZero(snapshot.totals.credit_line_total)
      ? []
      : [["Credit", negated(snapshot.totals.credit_line_total)] as [string, Decimal]]),
    ["Tax", snapshot.totals.tax_total],
  ];
  const labelX = COLUMNS[2].x;
  const labelWidth = COLUMNS[3].x + COLUMNS[3].width - labelX;
  const total = COLUMNS[4];
  const pair = (label: string, value: string, font: "regular" | "bold", size: number) => {
    doc.font(font).fontSize(size);
    reserve(doc.currentLineHeight(true));
    const top = doc.y;
    doc.text(value, total.x, top, { width: total.width, align: "right", lineBreak: false });
    doc.text(label, labelX, top, { width: labelWidth, align: "right", lineBreak: false });
    doc.y = top + doc.currentLineHeight(true);
  };
  for (const [label, value] of totals) pair(label, money(value), "regular", 10);
  doc.moveDown(0.3);
  pair(`Total ${currency}`, money(snapshot.totals.total), "bold", 12);
  doc.moveDown(2);
  doc.font("regular").fontSize(8).fillColor(GRAY);
  reserve(doc.currentLineHeight(true) * 2);
  doc.text(
    `The amounts are in ${currency} and are rounded to the currency for display. ` +
      "The total is the amount of the quote that the merchant sent.",
    PAGE.margin,
    doc.y,
    { width: CONTENT_WIDTH }
  );

  // Page footers. A footer is below the bottom margin, so remove the margin
  // while it is written, or PDFKit starts a new page.
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    const margin = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font("regular").fontSize(8).fillColor(GRAY).text(
      `${title} · Revision ${input.revision} · Page ${index - range.start + 1} of ${range.count}`,
      PAGE.margin,
      doc.page.height - margin / 2 - 4,
      { width: CONTENT_WIDTH, align: "center", lineBreak: false }
    );
    doc.page.margins.bottom = margin;
  }
  doc.end();
  return finished;
};
