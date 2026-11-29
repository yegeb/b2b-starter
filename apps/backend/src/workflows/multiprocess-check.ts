import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import {
  DURABLE_WORKFLOW_AWAIT_STEP_ID,
  DURABLE_WORKFLOW_ID,
  isMultiprocessCheckEnabled,
  multiprocessCheckProcess,
} from "../utils/multiprocess-check";

/**
 * Test-only durable workflow for the multi-process check (CMPE 48A task R2).
 *
 * The workflow exists only when `MULTIPROCESS_CHECK_ENABLED=1`. Its first step
 * is asynchronous: it leaves the transaction in progress and stores a
 * checkpoint, and a later `setStepSuccess` call from any process completes it.
 * The second step records which process finished the workflow.
 */
if (isMultiprocessCheckEnabled()) {
  const awaitStep = createStep(
    { name: DURABLE_WORKFLOW_AWAIT_STEP_ID, async: true },
    // Returning nothing leaves the step waiting. `setStepSuccess` later
    // supplies the string that the next step reads.
    async (): Promise<StepResponse<string> | void> => {}
  );

  const multiprocessCheckFinishStep = createStep(
    "multiprocess-check-finish",
    async (approval: string) =>
      new StepResponse({ approval, finished_by: multiprocessCheckProcess() })
  );

  createWorkflow(
    { name: DURABLE_WORKFLOW_ID, retentionTime: 3600 },
    () => new WorkflowResponse(multiprocessCheckFinishStep(awaitStep()))
  );
}
