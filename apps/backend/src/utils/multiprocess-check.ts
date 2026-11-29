/**
 * Switch and names shared by the multi-process check fixtures (CMPE 48A task
 * R2). The check in `scripts/check-multiprocess.mjs` starts two API processes
 * and one worker against one PostgreSQL and one Redis. It needs a subscriber
 * and a durable workflow to observe which process ran what.
 *
 * Those fixtures are inert unless `MULTIPROCESS_CHECK_ENABLED=1`. No
 * production path sets it, so a normal deployment registers no workflow and
 * its subscriber returns at once.
 */

export const MULTIPROCESS_CHECK_ENV = "MULTIPROCESS_CHECK_ENABLED";

/** Names the process in every fixture log line, for example `api-a` or `worker`. */
export const MULTIPROCESS_CHECK_PROCESS_ENV = "MULTIPROCESS_CHECK_PROCESS";

/** Prefix of every log line that the check reads. */
export const MULTIPROCESS_CHECK_MARKER = "MULTIPROCESS_CHECK";

export const DURABLE_WORKFLOW_ID = "multiprocess-check-durable";
export const DURABLE_WORKFLOW_AWAIT_STEP_ID = "multiprocess-check-await";

export function isMultiprocessCheckEnabled(
  env: Record<string, string | undefined> = process.env
): boolean {
  return env[MULTIPROCESS_CHECK_ENV] === "1";
}

export function multiprocessCheckProcess(
  env: Record<string, string | undefined> = process.env
): string {
  return env[MULTIPROCESS_CHECK_PROCESS_ENV] || "untagged";
}
