import {
  DistributedTransaction,
  TransactionOrchestrator,
} from "@medusajs/framework/orchestration";
import { installUnstoredWorkflowLoadSkip } from "../unstored-workflow-load";

describe("installUnstoredWorkflowLoadSkip", () => {
  const storage = {
    get: jest.fn(async () => undefined),
  };

  beforeAll(() => {
    DistributedTransaction.setStorage(storage as never);
    installUnstoredWorkflowLoadSkip();
    // A second call keeps the single patch.
    installUnstoredWorkflowLoadSkip();

    new TransactionOrchestrator({
      id: "b2b-test-unstored",
      definition: { action: "first", next: { action: "second" } },
    });
    new TransactionOrchestrator({
      id: "b2b-test-idempotent",
      definition: { action: "first" },
      options: { idempotent: true },
    });
    new TransactionOrchestrator({
      id: "b2b-test-retained",
      definition: { action: "first" },
      options: { retentionTime: 60 },
    });
    new TransactionOrchestrator({
      id: "b2b-test-async",
      definition: { action: "first", async: true },
    });
  });

  beforeEach(() => {
    storage.get.mockClear();
  });

  it("does not read the storage for a workflow that is never stored", async () => {
    expect(TransactionOrchestrator.getWorkflowOptions("b2b-test-unstored").store).toBeFalsy();

    await expect(
      DistributedTransaction.loadTransaction("b2b-test-unstored", "trx-1")
    ).resolves.toBeNull();
    expect(storage.get).not.toHaveBeenCalled();
  });

  it.each(["b2b-test-idempotent", "b2b-test-retained", "b2b-test-async"])(
    "reads the storage for the stored workflow %s",
    async (id) => {
      expect(TransactionOrchestrator.getWorkflowOptions(id).store).toBe(true);

      await DistributedTransaction.loadTransaction(id, "trx-2", { isCancelling: true });

      expect(storage.get).toHaveBeenCalledTimes(1);
      expect(storage.get).toHaveBeenCalledWith(
        `dtrx:${id}:trx-2`,
        expect.objectContaining({ store: true, isCancelling: true })
      );
    }
  );

  it("reads the storage for a workflow that this process has not registered", async () => {
    await DistributedTransaction.loadTransaction("b2b-test-unknown", "trx-3");

    expect(storage.get).toHaveBeenCalledTimes(1);
  });

  it("runs a workflow that is never stored without reading the storage", async () => {
    const orchestrator = new TransactionOrchestrator({
      id: "b2b-test-run",
      definition: { action: "only" },
    });
    const handler = jest.fn(async () => ({ ok: true }));

    const transaction = await orchestrator.beginTransaction({
      transactionId: "trx-4",
      handler,
      payload: {},
    });
    await orchestrator.resume(transaction);

    expect(handler).toHaveBeenCalled();
    expect(transaction.getState()).toBe("done");
    expect(storage.get).not.toHaveBeenCalled();
  });
});
