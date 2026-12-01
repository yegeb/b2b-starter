import { TemplateType } from "../shared/contract.ts";

/**
 * The content schema of each notification template (CMPE 48A task N2).
 *
 * The trigger checks the envelope, the recipient and the template reference
 * with the version 1 contract. The contract accepts any JSON object as
 * `content`, so the function checks the content fields of the template here
 * before it renders. Each field has a check and a format: the format is the
 * text that replaces the `{{field}}` placeholder.
 *
 * The rules follow the worker, which builds the content in
 * `apps/backend/src/workflows/publication/notification-recipients.ts`:
 *
 * | Field              | Check                                                  | Format            |
 * | ------------------ | ------------------------------------------------------ | ----------------- |
 * | `company_name`     | Text with at least one visible character               | One line, at most 200 characters |
 * | `order_display_id` | An integer of at least 1                               | Decimal           |
 * | `item_count`       | An integer of at least 0                               | Decimal           |
 * | `total`            | A decimal string in major units, for example `"59.5"`  | As it is          |
 * | `currency_code`    | Three ASCII letters                                    | Upper case        |
 *
 * The backend accepts any company name, so a name is not rejected for its
 * length or its characters: that would lose the notification. The format
 * replaces each run of control characters, line breaks and other white
 * space with one space, so the subject stays one header line, and it
 * shortens a longer name to 200 characters, the last of them `…`.
 * Fields that the template does not name are ignored. The detail of a failed
 * check names the fields only, never their values.
 */

export const MAX_TEXT_FIELD_LENGTH = 200;

type FieldRule = {
  check: (value: unknown) => boolean;
  format: (value: never) => string;
};

// Runs of white space, Unicode control characters (Cc) and the line and
// paragraph separators.
const SPACING = /[\s\p{Cc}\u2028\u2029]+/gu;
const DECIMAL = /^(0|[1-9][0-9]{0,29})(\.[0-9]{1,18})?$/;
const CURRENCY = /^[A-Za-z]{3}$/;

/** `value` on one line with single spaces, at most `MAX_TEXT_FIELD_LENGTH` characters. */
export const oneLine = (value: string): string => {
  const line = value.replace(SPACING, " ").trim();
  const characters = [...line];
  return characters.length > MAX_TEXT_FIELD_LENGTH
    ? `${characters.slice(0, MAX_TEXT_FIELD_LENGTH - 1).join("").trimEnd()}…`
    : line;
};

const text: FieldRule = {
  check: (value) => typeof value === "string" && oneLine(value).length > 0,
  format: (value: string) => oneLine(value),
};

const integerFrom = (minimum: number): FieldRule => ({
  check: (value) => Number.isSafeInteger(value) && (value as number) >= minimum,
  format: (value: number) => String(value),
});

const amount: FieldRule = {
  check: (value) => typeof value === "string" && DECIMAL.test(value),
  format: (value: string) => value,
};

const currency: FieldRule = {
  check: (value) => typeof value === "string" && CURRENCY.test(value),
  format: (value: string) => value.toUpperCase(),
};

/** The fields of each template type, in the order of the catalog. */
export const CONTENT_SCHEMAS: Record<TemplateType, Record<string, FieldRule>> = {
  [TemplateType.APPROVAL_REQUEST]: {
    company_name: text,
    item_count: integerFrom(0),
    total: amount,
    currency_code: currency,
  },
  [TemplateType.ORDER_CONFIRMATION]: {
    order_display_id: integerFrom(1),
    item_count: integerFrom(0),
    total: amount,
    currency_code: currency,
  },
};

export type ContentCheck =
  | { ok: true; fields: Record<string, string> }
  | { ok: false; invalid: string[] };

/**
 * Checks `content` against the schema of `type` and returns the formatted
 * value of each field, or the names of the missing and invalid fields.
 */
export const checkContent = (
  type: TemplateType,
  content: Record<string, unknown>
): ContentCheck => {
  const schema = CONTENT_SCHEMAS[type];
  const fields: Record<string, string> = {};
  const invalid: string[] = [];
  for (const [name, rule] of Object.entries(schema)) {
    const value = Object.hasOwn(content, name) ? content[name] : undefined;
    if (rule.check(value)) {
      fields[name] = rule.format(value as never);
    } else {
      invalid.push(name);
    }
  }
  return invalid.length ? { ok: false, invalid } : { ok: true, fields };
};
