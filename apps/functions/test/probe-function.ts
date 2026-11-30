import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  createPubSubTrigger,
  FileProcessedEventStore,
  FileRejectionStore,
  PermanentEventError,
  type Topic,
} from "../src/shared/index.ts";

/**
 * A test function for the local trigger run (CMPE 48A task E4). It wraps a
 * probe handler with the shared trigger and serves it with the Functions
 * Framework, as a deployed function does. The Pub/Sub emulator pushes to it.
 *
 *   node test/probe-function.ts
 *
 * | Variable                     | Use                                               |
 * | ---------------------------- | ------------------------------------------------- |
 * | `E4_PROBE_TOPIC`             | `notifications` or `quote-documents`              |
 * | `E4_PROBE_HOST`, `_PORT`     | Listen address                                    |
 * | `E4_PROBE_STATE_DIR`         | Receipts, rejections, effects and crash markers   |
 * | `E4_PROBE_MAX_EVENT_AGE_MS`  | The age bound of the trigger                      |
 * | `E4_PROBE_PLAN`              | JSON: event ID to `transient_failures`, `always_fail`, `permanent` or `crash_after_complete` |
 *
 * The handler appends one line to `effects.jsonl` for each run that
 * succeeds, so the test counts logical effects. No N2 or Q2 business logic
 * runs here.
 */

type Step = {
  transient_failures?: number;
  always_fail?: boolean;
  permanent?: boolean;
  crash_after_complete?: boolean;
};

const require = createRequire(import.meta.url);
const functions = require("@google-cloud/functions-framework") as typeof import("@google-cloud/functions-framework");
const { getTestServer } = require("@google-cloud/functions-framework/testing") as typeof import("@google-cloud/functions-framework/testing");

const env = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
};

const stateDir = env("E4_PROBE_STATE_DIR");
const plan = JSON.parse(process.env.E4_PROBE_PLAN ?? "{}") as Record<string, Step>;
const failures = new Map<string, number>();
await mkdir(stateDir, { recursive: true });

const line = (tag: string, value: unknown) =>
  process.stdout.write(`${tag} ${JSON.stringify(value)}\n`);

const trigger = createPubSubTrigger({
  name: `e4-probe-${env("E4_PROBE_TOPIC")}`,
  topic: env("E4_PROBE_TOPIC") as Topic,
  receipts: new FileProcessedEventStore(join(stateDir, "receipts")),
  rejections: new FileRejectionStore(join(stateDir, "rejections.jsonl")),
  maxEventAgeMs: Number(env("E4_PROBE_MAX_EVENT_AGE_MS")),
  async handle(envelope, context) {
    const step = plan[envelope.event_id] ?? {};
    if (step.permanent) {
      throw new PermanentEventError(
        "RECIPIENT_REJECTED",
        "the provider rejected buyer@example.com"
      );
    }
    const failed = failures.get(envelope.event_id) ?? 0;
    if (step.always_fail || failed < (step.transient_failures ?? 0)) {
      failures.set(envelope.event_id, failed + 1);
      throw Object.assign(new Error("provider timeout for buyer@example.com"), {
        code: "PROVIDER_TIMEOUT",
      });
    }
    await appendFile(
      join(stateDir, "effects.jsonl"),
      `${JSON.stringify({
        event_id: envelope.event_id,
        message_id: context.messageId,
        pid: process.pid,
      })}\n`
    );
    return { effect: "recorded" };
  },
});

functions.cloudEvent("e4Probe", async (cloudEvent: unknown) => {
  const outcome = await trigger.handle(cloudEvent);
  const step =
    outcome.outcome === "processed" ? plan[outcome.eventId] : undefined;
  if (step?.crash_after_complete) {
    try {
      // Stop once for the event, after the receipt and before the
      // acknowledgement. Event IDs hold only safe characters.
      await writeFile(join(stateDir, `crashed-${outcome.eventId}`), "", {
        flag: "wx",
      });
      line("E4_PROBE_CRASH", { event_id: outcome.eventId, pid: process.pid });
      process.kill(process.pid, "SIGKILL");
    } catch {
      // The marker exists: a process already stopped once for this event.
    }
  }
});

const server = getTestServer("e4Probe");
server.on("request", (request) => {
  line("E4_REQUEST", {
    path: request.url,
    bytes: Number(request.headers["content-length"] ?? 0),
  });
});
server.listen(Number(env("E4_PROBE_PORT")), env("E4_PROBE_HOST"), () => {
  line("E4_PROBE_READY", { pid: process.pid, port: Number(env("E4_PROBE_PORT")) });
});
