import type { ExecArgs, ILockingModule, IWorkflowEngineService } from "@medusajs/framework/types";
import { MedusaError, Modules, TransactionHandlerType } from "@medusajs/framework/utils";
import { StepResponse } from "@medusajs/framework/workflows-sdk";
import { describeRuntimeProviders } from "../utils/runtime-providers";
import {
  DURABLE_WORKFLOW_AWAIT_STEP_ID,
  DURABLE_WORKFLOW_ID,
  isMultiprocessCheckEnabled,
  MULTIPROCESS_CHECK_MARKER,
  multiprocessCheckProcess,
} from "../utils/multiprocess-check";

/**
 * Actions for the multi-process check (CMPE 48A task R2). The check in
 * `scripts/check-multiprocess.mjs` runs each action as its own
 * `medusa exec` process, so a durable workflow or a lock crosses a real
 * process boundary. Every action prints lines that start with
 * `MULTIPROCESS_CHECK` and names no credential.
 *
 *   medusa exec ./src/scripts/multiprocess-check.ts <action> [arguments]
 *
 * | Action                          | What it does                                             |
 * | ------------------------------- | -------------------------------------------------------- |
 * | `providers`                     | Print the effective providers.                           |
 * | `workflow-start <transaction>`  | Start the durable workflow and leave it waiting.         |
 * | `workflow-resume <transaction>` | Complete the waiting step from this process.             |
 * | `lock-hold <key> <owner>`       | Acquire a lock and keep it until stdin gets `release`.   |
 * | `lock-try <key> <owner>`        | Try to acquire the lock once and report the outcome.     |
 *
 * The script refuses to run unless `MULTIPROCESS_CHECK_ENABLED=1`.
 */
export default async function multiprocessCheck({ container, args }: ExecArgs) {
  if (!isMultiprocessCheckEnabled()) {
    throw new MedusaError(
      MedusaError.Types.NOT_ALLOWED,
      "Set MULTIPROCESS_CHECK_ENABLED=1 to run the multi-process check actions."
    );
  }

  const [action, ...rest] = args ?? [];
  const processName = multiprocessCheckProcess();
  const say = (message: string) =>
    console.log(`${MULTIPROCESS_CHECK_MARKER} ${message} process=${processName} pid=${process.pid}`);
  const need = (index: number, name: string) => {
    if (!rest[index]) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, `${action} needs the argument <${name}>.`);
    }
    return rest[index];
  };

  if (action === "providers") {
    say(`providers report=${JSON.stringify(describeRuntimeProviders(container))}`);
    return;
  }

  if (action === "workflow-start" || action === "workflow-resume") {
    const engine: IWorkflowEngineService = container.resolve(Modules.WORKFLOW_ENGINE);
    const transactionId = need(0, "transaction");

    if (action === "workflow-start") {
      const { transaction } = await engine.run(DURABLE_WORKFLOW_ID, { transactionId });
      say(`workflow-started transaction=${transactionId} finished=${transaction.hasFinished()}`);
      return;
    }

    const { transaction, result } = await engine.setStepSuccess({
      idempotencyKey: {
        action: TransactionHandlerType.INVOKE,
        transactionId,
        stepId: DURABLE_WORKFLOW_AWAIT_STEP_ID,
        workflowId: DURABLE_WORKFLOW_ID,
      },
      stepResponse: new StepResponse("approved"),
    });
    say(
      `workflow-resumed transaction=${transactionId} finished=${transaction.hasFinished()} ` +
        `result=${JSON.stringify(result)}`
    );
    return;
  }

  if (action === "lock-hold" || action === "lock-try") {
    const locking: ILockingModule = container.resolve(Modules.LOCKING);
    const key = need(0, "key");
    const ownerId = need(1, "owner");

    try {
      await locking.acquire(key, { ownerId, expire: 120 });
    } catch (error) {
      say(`lock-rejected key=${key} owner=${ownerId} reason=${JSON.stringify((error as Error).message)}`);
      return;
    }
    say(`lock-acquired key=${key} owner=${ownerId}`);

    if (action === "lock-hold") {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 120_000);
        process.stdin.on("data", (chunk) => {
          if (chunk.toString().includes("release")) {
            clearTimeout(timer);
            resolve();
          }
        });
        process.stdin.on("end", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }

    await locking.release(key, { ownerId });
    say(`lock-released key=${key} owner=${ownerId}`);
    return;
  }

  throw new MedusaError(
    MedusaError.Types.INVALID_DATA,
    `Unknown action "${action}". Use providers, workflow-start, workflow-resume, lock-hold or lock-try.`
  );
}
