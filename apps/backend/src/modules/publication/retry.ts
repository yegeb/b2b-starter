import { MedusaError } from "@medusajs/framework/utils";

/**
 * Retry rules of the worker publisher (CMPE 48A task E3).
 *
 * A failed publish keeps its row `pending`. The publisher stores the next
 * attempt time from a bounded exponential backoff with jitter:
 *
 *   ceiling(n) = min(maxDelayMs, initialDelayMs * multiplier^(n - 1))
 *   delay(n)   = ceiling(n) / 2 + random * ceiling(n) / 2
 *
 * `n` is the number of attempts so far. The delay of attempt `n` is in
 * [ceiling(n) / 2, ceiling(n)], so no delay is longer than `maxDelayMs`.
 *
 * E3 retries every error and records whether its class is transient. Task E4
 * adds the terminal failure state for errors that are not transient.
 */

export type RetryPolicy = {
  initialDelayMs: number;
  multiplier: number;
  maxDelayMs: number;
};

/** 1 s, 2 s, 4 s, ... up to 60 s, each with jitter. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  initialDelayMs: 1_000,
  multiplier: 2,
  maxDelayMs: 60_000,
};

export const assertRetryPolicy = (policy: RetryPolicy): RetryPolicy => {
  const { initialDelayMs, multiplier, maxDelayMs } = policy;
  if (
    !Number.isFinite(initialDelayMs) ||
    initialDelayMs <= 0 ||
    !Number.isFinite(multiplier) ||
    multiplier < 1 ||
    !Number.isFinite(maxDelayMs) ||
    maxDelayMs < initialDelayMs
  ) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A retry policy needs initialDelayMs > 0, multiplier >= 1 and maxDelayMs >= initialDelayMs"
    );
  }
  return policy;
};

/** The upper bound of the delay after `attempts` attempts. */
export const retryDelayCeilingMs = (
  attempts: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY
): number => {
  const exponent = Math.max(0, Math.floor(attempts) - 1);
  return Math.min(
    policy.maxDelayMs,
    policy.initialDelayMs * Math.pow(policy.multiplier, exponent)
  );
};

/** The delay before the next attempt, after `attempts` attempts. */
export const retryDelayMs = (
  attempts: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  random: () => number = Math.random
): number => {
  const ceiling = retryDelayCeilingMs(attempts, policy);
  const jitter = Math.min(1, Math.max(0, random()));
  return Math.round(ceiling / 2 + (jitter * ceiling) / 2);
};

/**
 * The gRPC status codes that the installed client retries for `Publish`
 * (`@google-cloud/pubsub-api` `publisher_client_config.json`). The publisher
 * treats them as transient (#140).
 */
export const TRANSIENT_GRPC_CODES: Record<number, string> = {
  1: "CANCELLED",
  2: "UNKNOWN",
  4: "DEADLINE_EXCEEDED",
  8: "RESOURCE_EXHAUSTED",
  10: "ABORTED",
  13: "INTERNAL",
  14: "UNAVAILABLE",
};

const GRPC_CODE_NAMES: Record<number, string> = {
  0: "OK",
  3: "INVALID_ARGUMENT",
  5: "NOT_FOUND",
  6: "ALREADY_EXISTS",
  7: "PERMISSION_DENIED",
  9: "FAILED_PRECONDITION",
  11: "OUT_OF_RANGE",
  12: "UNIMPLEMENTED",
  15: "DATA_LOSS",
  16: "UNAUTHENTICATED",
  ...TRANSIENT_GRPC_CODES,
};

/** Node.js socket and DNS errors that a later attempt can clear. */
export const TRANSIENT_NETWORK_CODES = [
  "ECONNREFUSED",
  "ECONNRESET",
  "ECONNABORTED",
  "EPIPE",
  "ETIMEDOUT",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EAI_AGAIN",
] as const;

export type PublishErrorClass = {
  /** The gRPC status name, the Node.js error code or `UNKNOWN`. */
  code: string;
  transient: boolean;
};

export const classifyPublishError = (error: unknown): PublishErrorClass => {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "number") {
    return {
      code: GRPC_CODE_NAMES[code] ?? `GRPC_${code}`,
      transient: code in TRANSIENT_GRPC_CODES,
    };
  }
  if (typeof code === "string") {
    return {
      code,
      transient: (TRANSIENT_NETWORK_CODES as readonly string[]).includes(code),
    };
  }
  return { code: "UNKNOWN", transient: false };
};

const MAX_ERROR_LENGTH = 500;

/** The code and the first line of the message, for the `last_error` column. */
export const describePublishError = (error: unknown): string => {
  const { code } = classifyPublishError(error);
  const message =
    error instanceof Error ? error.message : String(error ?? "unknown error");
  const firstLine = message.split("\n")[0].trim();
  return `${code}: ${firstLine}`.slice(0, MAX_ERROR_LENGTH);
};
