import * as functions from "@google-cloud/functions-framework";
import { createRequire } from "node:module";
import { notificationStoresFromEnvironment } from "../src/notification/capture.ts";
import { createNotificationTrigger } from "../src/notification/trigger.ts";
import { Fault, FaultyTransport, type FaultRule } from "./email-adapters.ts";

/**
 * Serves the notification function with fault injection for the N3
 * emulator suite (CMPE 48A task N3).
 *
 *   node test/notification-faults-function.ts
 *
 * The function is the one of `src/index.ts`: the same stores from the
 * environment and the same trigger. Only its transport is wrapped in a
 * `FaultyTransport`, which injects the faults of `NOTIFICATION_TEST_FAULTS`
 * and writes one JSON line for each call of the transport.
 *
 * | Variable                              | Use                                          |
 * | ------------------------------------- | -------------------------------------------- |
 * | `NOTIFICATION_FUNCTION_HOST`, `_PORT` | Listen address                               |
 * | `NOTIFICATION_TEST_FAULTS`            | JSON list of `{ event_id, fault, times }`    |
 * | The variables of `notification-function.ts` | The settings of the function           |
 */

const require = createRequire(import.meta.url);
const { getTestServer } = require("@google-cloud/functions-framework/testing") as typeof import("@google-cloud/functions-framework/testing");

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const FAULTS = new Set<string>(Object.values(Fault));

const rules = JSON.parse(process.env.NOTIFICATION_TEST_FAULTS ?? "[]") as FaultRule[];
for (const rule of rules) {
  if (typeof rule.event_id !== "string" || !FAULTS.has(rule.fault) || !(rule.times > 0)) {
    throw new Error("NOTIFICATION_TEST_FAULTS holds an invalid rule");
  }
}

let trigger: ReturnType<typeof createNotificationTrigger> | undefined;
functions.cloudEvent("notification", async (event: unknown) => {
  if (!trigger) {
    const stores = notificationStoresFromEnvironment();
    trigger = createNotificationTrigger({
      ...stores,
      transport: new FaultyTransport(stores.transport, rules, ({ call, ...fields }) => {
        process.stdout.write(`${JSON.stringify({ adapter_call: call, ...fields })}\n`);
      }),
    });
  }
  await trigger.cloudEventFunction(event);
});

const port = Number(env("NOTIFICATION_FUNCTION_PORT"));
getTestServer("notification").listen(port, env("NOTIFICATION_FUNCTION_HOST"), () => {
  process.stdout.write(`NOTIFICATION_FUNCTION_READY ${JSON.stringify({ pid: process.pid, port })}\n`);
});
