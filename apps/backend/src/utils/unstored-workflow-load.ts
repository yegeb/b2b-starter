import {
  DistributedTransaction,
  TransactionOrchestrator,
} from "@medusajs/framework/orchestration";

/**
 * Skip the checkpoint read of workflows that are never stored (#334).
 *
 * Medusa 2.22.7 starts every workflow run with
 * `DistributedTransaction.loadTransaction`, which asks the workflow engine's
 * storage for an earlier checkpoint of the same transaction ID. With the
 * Redis workflow engine each such read is a PostgreSQL query of
 * `workflow_execution` and a Redis GET. In the load mix this was the most
 * frequent statement: about 3.7 of the about 52 statements of a Store or
 * Admin request, because the cart routes run several nested workflows.
 *
 * A checkpoint exists only for a workflow whose options set `store`:
 * `DistributedTransaction.saveCheckpoint` returns without saving when the
 * workflow's registered options (`TransactionOrchestrator.getWorkflowOptions`)
 * do not set it. Medusa sets `store` for every workflow that is idempotent,
 * keeps a retention time, has async steps, or has a step or transaction
 * timeout or retry interval. For any other workflow the read always finds
 * nothing, so this returns `null` at once, as the storage would. A workflow
 * that this process has not registered still reads the storage.
 */

type LoadTransaction = typeof DistributedTransaction.loadTransaction;

type Patchable = {
  loadTransaction: LoadTransaction;
  [installed]?: boolean;
};

type OptionsSource = {
  getWorkflowOptions: (modelId: string) => { store?: boolean } | undefined;
};

const installed = Symbol.for("b2b.unstoredWorkflowLoad");

export function installUnstoredWorkflowLoadSkip(
  transaction: Patchable = DistributedTransaction as unknown as Patchable,
  orchestrator: OptionsSource = TransactionOrchestrator
): void {
  if (transaction[installed]) {
    return;
  }

  const load = transaction.loadTransaction;

  transaction.loadTransaction = async function loadTransaction(
    this: unknown,
    modelId,
    transactionId,
    options
  ) {
    const workflowOptions = orchestrator.getWorkflowOptions(modelId);

    if (workflowOptions && !workflowOptions.store) {
      return null;
    }

    return load.call(this, modelId, transactionId, options);
  };
  transaction[installed] = true;
}
