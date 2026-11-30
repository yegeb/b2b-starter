/**
 * Terminal failure reasons of the worker publisher (CMPE 48A task E4) and
 * of notification routing (task N1).
 *
 * A reason is `<CODE>: <detail>`. The code is a gRPC status name or one of
 * the local codes below, so a reviewer can group failed rows by code. The
 * detail is redacted: it never holds envelope content, and the rules below
 * remove e-mail addresses, URLs and credentials from provider messages.
 */

export const PublicationFailureCode = {
  /** The envelope version is not the version that this publisher sends. */
  UNSUPPORTED_VERSION: "UNSUPPORTED_VERSION",
  /** The kind has no topic. */
  UNKNOWN_KIND: "UNKNOWN_KIND",
  /** The envelope does not match its row, or a required field is missing. */
  INVALID_ENVELOPE: "INVALID_ENVELOPE",
  /** The message data is larger than `PUBLICATION_MESSAGE_MAX_BYTES`. */
  MESSAGE_TOO_LARGE: "MESSAGE_TOO_LARGE",
  /** Every attempt of the attempt budget failed. */
  ATTEMPTS_EXHAUSTED: "ATTEMPTS_EXHAUSTED",
  /**
   * The recipient rule of a notification effect found no recipient (N1).
   * The effect has an `unrouted` record and no envelope.
   */
  NO_RECIPIENT: "NO_RECIPIENT",
} as const;

export type PublicationFailureCode =
  (typeof PublicationFailureCode)[keyof typeof PublicationFailureCode];

/** The longest stored reason. */
export const MAX_FAILURE_REASON_LENGTH = 300;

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
 * bounded. The rules are patterns, so a caller must still keep customer
 * details out of the messages that it builds.
 */
export const redactFailureText = (text: string): string => {
  let line = String(text ?? "").split(/\r?\n/)[0];
  for (const [pattern, replacement] of REDACTIONS) {
    line = line.replace(pattern, replacement);
  }
  line = line.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  return line.slice(0, MAX_FAILURE_REASON_LENGTH);
};

/** `<CODE>: <redacted detail>`, at most `MAX_FAILURE_REASON_LENGTH` characters. */
export const failureReason = (code: string, detail: string): string =>
  `${code}: ${redactFailureText(detail)}`.slice(0, MAX_FAILURE_REASON_LENGTH);
