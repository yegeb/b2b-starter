import {
  errorHandler,
  type MedusaErrorHandlerFunction,
} from "@medusajs/framework/http";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * The message of the error that a locking provider throws when it cannot get
 * a lock in time. The in-memory provider of `@medusajs/locking` and the
 * `@medusajs/locking-redis` provider both use it.
 */
export const LOCK_WAIT_TIMEOUT_MESSAGE = "Timed-out acquiring lock.";

/**
 * Tell if an error is a lock wait timeout. A workflow step error reaches the
 * error handler serialized, as a plain object with the message of the error.
 */
export const isLockWaitTimeout = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  (error as { message?: unknown }).message === LOCK_WAIT_TIMEOUT_MESSAGE;

/**
 * Answer a lock wait timeout with 409, which the client can retry (#255).
 *
 * Medusa core waits for some locks with the default wait of the locking
 * provider. For example, `reserveInventoryStep` of the cart completion locks
 * each inventory item of the cart. When many completions wait for the same
 * item, the later ones time out. The Redis provider throws a `CONFLICT`
 * error, which Medusa answers with 409. The in-memory provider throws a plain
 * `Error`, which Medusa answers with 500 `unknown_error`. This handler
 * changes the in-memory error to the same `CONFLICT` error, so both providers
 * answer 409 `invalid_state_error`. A failed completion releases what it
 * reserved, so a retry of the same request is safe. Every other error goes
 * to Medusa's error handler unchanged.
 */
export const lockTimeoutErrorHandler = (): MedusaErrorHandlerFunction => {
  const handleError = errorHandler();
  const handler: typeof handleError = (error, req, res, next) =>
    handleError(
      isLockWaitTimeout(error)
        ? new MedusaError(MedusaError.Types.CONFLICT, LOCK_WAIT_TIMEOUT_MESSAGE)
        : error,
      req,
      res,
      next
    );
  // Medusa mounts the handler as Express error middleware. Its handler type
  // uses the Medusa request and response types, which omit deprecated
  // Express methods such as `req.param`.
  return handler as unknown as MedusaErrorHandlerFunction;
};
