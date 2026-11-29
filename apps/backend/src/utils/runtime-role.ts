import { MedusaError } from "@medusajs/framework/utils";

/**
 * Process role selection for Medusa 2.22.7.
 *
 * `MEDUSA_WORKER_MODE` picks what one backend process does:
 *
 * | Value    | HTTP routes and Admin | Event, workflow and job workers |
 * | -------- | --------------------- | ------------------------------- |
 * | `server` | yes                   | no                              |
 * | `worker` | no (only `/health`)   | yes                             |
 * | `shared` | yes                   | yes                             |
 *
 * Medusa reads the variable itself. It treats a value that is not one of the
 * three like `shared`: a mistyped `wroker` starts a process that serves HTTP and
 * also consumes events and workflow jobs, so it competes with the real worker,
 * and nothing in the logs says so. This module rejects such a value at
 * startup. An unset or blank variable keeps the Medusa default, `shared`, so
 * local development and one-process runs need no setting.
 */

export const WORKER_MODES = ["server", "worker", "shared"] as const;

export type WorkerMode = (typeof WORKER_MODES)[number];

export type RuntimeRole = {
  workerMode: WorkerMode;
  /** Spread into `defineConfig({ admin })`. The worker serves no Admin. */
  admin: { disable: boolean };
};

export function resolveRuntimeRole(
  env: Record<string, string | undefined> = process.env
): RuntimeRole {
  const value = env.MEDUSA_WORKER_MODE?.trim();

  if (value && !(WORKER_MODES as readonly string[]).includes(value)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `MEDUSA_WORKER_MODE must be one of ${WORKER_MODES.join(", ")} or unset. Received "${value}".`
    );
  }

  const workerMode = (value || "shared") as WorkerMode;

  return { workerMode, admin: { disable: workerMode === "worker" } };
}
