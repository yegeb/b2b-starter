import { createRequire } from "node:module";
import "../src/index.ts";

/**
 * Serves the `notification` function of `src/index.ts` with the Functions
 * Framework for the N2 emulator suite, as a deployed function does.
 *
 *   node test/notification-function.ts
 *
 * | Variable                             | Use                                  |
 * | ------------------------------------ | ------------------------------------ |
 * | `NOTIFICATION_FUNCTION_HOST`, `_PORT` | Listen address                      |
 * | `CLOUD_STORAGE_NOTIFICATIONS_BUCKET` | The private capture bucket           |
 * | `NOTIFICATION_CAPTURE_PREFIX`        | The prefix of the captured objects   |
 * | `NOTIFICATION_DESTINATION_MODE`      | `test` or `recipient`                |
 * | `CLOUD_STORAGE_EMULATOR_HOST`        | The local Cloud Storage emulator     |
 */

const require = createRequire(import.meta.url);
const { getTestServer } = require("@google-cloud/functions-framework/testing") as typeof import("@google-cloud/functions-framework/testing");

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const port = Number(env("NOTIFICATION_FUNCTION_PORT"));
getTestServer("notification").listen(port, env("NOTIFICATION_FUNCTION_HOST"), () => {
  process.stdout.write(`NOTIFICATION_FUNCTION_READY ${JSON.stringify({ pid: process.pid, port })}\n`);
});
