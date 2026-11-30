import { createRequire } from "node:module";
import "../src/index.ts";

/**
 * Serves the `quoteDocument` function of `src/index.ts` with the Functions
 * Framework for the Q2 emulator suite, as a deployed function does.
 *
 *   node test/quote-function.ts
 *
 * | Variable                               | Use                                |
 * | -------------------------------------- | ---------------------------------- |
 * | `QUOTE_FUNCTION_HOST`, `_PORT`         | Listen address                     |
 * | `CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET` | The private document bucket        |
 * | `CLOUD_STORAGE_EMULATOR_HOST`          | The local Cloud Storage emulator   |
 */

const require = createRequire(import.meta.url);
const { getTestServer } = require("@google-cloud/functions-framework/testing") as typeof import("@google-cloud/functions-framework/testing");

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const port = Number(env("QUOTE_FUNCTION_PORT"));
getTestServer("quoteDocument").listen(port, env("QUOTE_FUNCTION_HOST"), () => {
  process.stdout.write(`QUOTE_FUNCTION_READY ${JSON.stringify({ pid: process.pid, port })}\n`);
});
