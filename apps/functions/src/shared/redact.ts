/**
 * Redaction of failure text for logs and failure records (CMPE 48A task E4).
 *
 * The rules match the worker publisher (`apps/backend` publication module
 * `failures.ts`), and both test suites check them with
 * `fixtures/v1/redaction-cases.json`. They are patterns, so a handler must
 * still keep customer details out of the error messages that it builds.
 */

/** The longest stored reason. */
export const MAX_REASON_LENGTH = 300;

const REDACTIONS: [RegExp, string][] = [
  // A URL can hold credentials or a signed query. Replace all of it.
  [/[A-Za-z][A-Za-z0-9+.-]*:\/\/[^\s"'<>]+/g, "<url>"],
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, "<email>"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, "$1 <redacted>"],
  [
    /\b(password|passwd|secret|token|api[_-]?key|authorization|credentials?)(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
    "$1$2<redacted>",
  ],
];

/**
 * The first line of `text` with e-mail addresses, URLs, bearer tokens and
 * credential assignments replaced, control characters removed and the length
 * bounded.
 */
export const redactText = (text: string): string => {
  let line = String(text ?? "").split(/\r?\n/)[0] ?? "";
  for (const [pattern, replacement] of REDACTIONS) {
    line = line.replace(pattern, replacement);
  }
  line = line.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return line.slice(0, MAX_REASON_LENGTH);
};

/** `<CODE>: <redacted detail>`, at most `MAX_REASON_LENGTH` characters. */
export const reasonOf = (code: string, detail: string): string =>
  `${code}: ${redactText(detail)}`.slice(0, MAX_REASON_LENGTH);

const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

/** A code that is safe to log, or `fallback`. */
export const safeCode = (value: unknown, fallback: string): string =>
  typeof value === "string" && SAFE_CODE.test(value) ? value : fallback;
