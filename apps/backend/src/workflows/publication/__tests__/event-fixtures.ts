import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The versioned transport contract fixtures (CMPE 48A task E4). The worker
 * tests check that the publisher builds these messages, and the function
 * tests in `apps/functions` check that the trigger accepts or rejects them.
 */
export const EVENT_FIXTURES_DIR = join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "functions",
  "fixtures",
  "v1"
);

export const readEventFixture = <T = unknown>(name: string): T =>
  JSON.parse(readFileSync(join(EVENT_FIXTURES_DIR, name), "utf8")) as T;
