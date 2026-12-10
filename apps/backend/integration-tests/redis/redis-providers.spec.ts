import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import {
  createStep,
  createWorkflow,
  StepResponse,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk";
import { MedusaError, Modules, TransactionHandlerType } from "@medusajs/framework/utils";
import type {
  IEventBusModuleService,
  ILockingModule,
  IWorkflowEngineService,
} from "@medusajs/framework/types";
import Redis from "ioredis";
import { adminHeaders, createAdminUser } from "../utils/admin";
import { waitForRedisEventBusIdle } from "../utils/event-bus";
import { describeRuntimeProviders } from "../../src/utils/runtime-providers";

jest.setTimeout(120 * 1000);

// This suite proves the Redis wiring on a disposable, password-protected Redis.
// It reads the connection string from REDIS_URL, which the
// `test:integration:redis` script requires. The runner loads medusa-config.ts,
// so the same variable switches the application to Redis.
const redisUrl = process.env.REDIS_URL as string;
const redisPassword = decodeURIComponent(new URL(redisUrl).password);

// The same address with the credentials removed.
const redisUrlWithoutPassword = (() => {
  const url = new URL(redisUrl);
  url.username = "";
  url.password = "";
  return url.toString();
})();

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const waitFor = async (check: () => Promise<boolean> | boolean, what: string) => {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check()) {
      return;
    }
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${what}`);
};

// An async step leaves the transaction in progress, so the engine has to keep
// its checkpoint in its storage until `setStepSuccess` completes the step.
const WORKFLOW_ID = "r1-redis-probe-workflow";
const STEP_ID = "r1-redis-probe-step";
const probeStep = createStep({ name: STEP_ID, async: true }, async () => {});
createWorkflow(WORKFLOW_ID, () => new WorkflowResponse(probeStep()));

const EVENT_QUEUE_COUNTER = "RedisEventBusService:events-queue:id";

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let redis: Redis;

    const keys = async (pattern: string) => redis.keys(pattern);

    beforeAll(() => {
      redis = new Redis(redisUrl);
    });

    afterAll(async () => {
      await redis.quit();
    });

    it("runs against a Redis that requires the password in REDIS_URL", async () => {
      expect(redisPassword).not.toBe("");
      expect(await redis.ping()).toBe("PONG");

      // Without the password the server answers every command with NOAUTH.
      // The ready check is off so that the client reaches the server and gets
      // that answer instead of retrying the failed handshake.
      const anonymous = new Redis(redisUrlWithoutPassword, {
        enableReadyCheck: false,
        maxRetriesPerRequest: 1,
      });
      anonymous.on("error", () => {});
      try {
        await expect(anonymous.ping()).rejects.toThrow(/NOAUTH/);
      } finally {
        anonymous.disconnect();
      }
    });

    it("selects the Redis providers for sessions, events, workflows and locks", () => {
      const providers = describeRuntimeProviders(getContainer());
      expect(JSON.stringify(providers)).not.toContain(redisPassword);
      expect(providers).toEqual({
        workerMode: "shared",
        sessionStore: "redis",
        eventBus: {
          module: "@medusajs/medusa/event-bus-redis",
          service: "RedisEventBusService",
        },
        workflowEngine: {
          module: "@medusajs/medusa/workflow-engine-redis",
          service: "WorkflowsModuleService",
          storage: "RedisDistributedTransactionStorage",
        },
        locking: {
          module: "@medusajs/medusa/locking",
          service: "LockingModuleService",
          defaultProvider: "locking-redis",
          providers: [
            {
              resolve: "@medusajs/medusa/locking-redis",
              id: "locking-redis",
              isDefault: true,
            },
          ],
        },
      });
    });

    it("stores an HTTP session in Redis under the sess: prefix", async () => {
      const before = new Set(await keys("sess:*"));
      await createAdminUser(adminHeaders, getContainer(), api);

      const response = await api.post("/auth/session", {}, adminHeaders);
      expect(response.status).toBe(200);
      expect(String(response.headers["set-cookie"])).toContain("connect.sid=");

      const created = (await keys("sess:*")).filter((key) => !before.has(key));
      expect(created).toHaveLength(1);

      const session = JSON.parse((await redis.get(created[0])) as string);
      expect(session.auth_context.actor_type).toBe("user");
      // The default cookie lifetime is ten hours.
      const ttl = await redis.ttl(created[0]);
      expect(ttl).toBeGreaterThan(9.9 * 60 * 60);
      expect(ttl).toBeLessThanOrEqual(10 * 60 * 60);
    });

    it("delivers an event through the Redis event bus queue", async () => {
      const eventBus: IEventBusModuleService = getContainer().resolve(Modules.EVENT_BUS);
      const received: unknown[] = [];
      eventBus.subscribe("r1.redis.probe", async (event) => {
        received.push(event.data);
      });
      // BullMQ numbers every job it adds to the queue with this counter.
      const jobsBefore = Number((await redis.get(EVENT_QUEUE_COUNTER)) ?? 0);

      await eventBus.emit({ name: "r1.redis.probe", data: { marker: "r1" } });

      await waitFor(() => received.length === 1, "the subscriber to receive the event");
      expect(received).toEqual([{ marker: "r1" }]);
      expect(Number(await redis.get(EVENT_QUEUE_COUNTER))).toBe(jobsBefore + 1);
    });

    it("reports the event bus idle only after a delayed retry has run", async () => {
      const eventBus: IEventBusModuleService = getContainer().resolve(Modules.EVENT_BUS);
      let attempts = 0;
      eventBus.subscribe(
        "r1.redis.retry-probe",
        async () => {
          attempts++;
          if (attempts === 1) {
            throw new MedusaError(MedusaError.Types.UNEXPECTED_STATE, "R1 deliberate failure");
          }
        },
        { subscriberId: "r1-retry-probe" }
      );

      // As a seed subscriber whose query the test runner stops: the first
      // attempt fails, and BullMQ keeps the job delayed for the backoff.
      await eventBus.emit({
        name: "r1.redis.retry-probe",
        data: {},
        options: { attempts: 2, backoff: { type: "fixed", delay: 1000 } },
      });
      await waitFor(() => attempts === 1, "the first attempt");

      await waitForRedisEventBusIdle(getContainer());
      expect(attempts).toBe(2);
    });

    it("keeps a workflow checkpoint in Redis until the async step completes", async () => {
      const engine: IWorkflowEngineService = getContainer().resolve(Modules.WORKFLOW_ENGINE);
      const transactionId = `r1-redis-${Date.now()}`;

      const { transaction } = await engine.run(WORKFLOW_ID, { transactionId });

      expect(transaction.hasFinished()).toBe(false);
      const checkpointKeys = await keys(`*${transactionId}*`);
      expect(checkpointKeys).not.toHaveLength(0);

      await engine.setStepSuccess({
        idempotencyKey: {
          action: TransactionHandlerType.INVOKE,
          transactionId,
          stepId: STEP_ID,
          workflowId: WORKFLOW_ID,
        },
        stepResponse: new StepResponse("done"),
      });

      // A finished workflow without a retention time leaves no checkpoint behind.
      await waitFor(
        async () => (await keys(`*${transactionId}*`)).length === 0,
        "the finished workflow to clear its Redis checkpoint"
      );
    });

    it("excludes a second owner of the same lock through Redis", async () => {
      const locking: ILockingModule = getContainer().resolve(Modules.LOCKING);
      const key = `r1-redis-lock-${Date.now()}`;

      await locking.acquire(key, { ownerId: "owner-a", expire: 30 });
      expect(await keys("medusa_lock:*")).toContain(`medusa_lock:${key}`);

      await expect(locking.acquire(key, { ownerId: "owner-b" })).rejects.toThrow(
        /Failed to acquire lock/
      );

      await locking.release(key, { ownerId: "owner-a" });
      await expect(
        locking.acquire(key, { ownerId: "owner-b", expire: 30 })
      ).resolves.toBeUndefined();
      await locking.release(key, { ownerId: "owner-b" });
    });

    it("waits up to the configured 15 s for a busy lock instead of the 5 s default", async () => {
      // Medusa core steps such as the inventory reservation of a cart
      // completion lock without their own wait, so they use this one (#255).
      const locking: ILockingModule = getContainer().resolve(Modules.LOCKING);
      const key = `r1-redis-lock-wait-${Date.now()}`;
      const holdMs = 7_000;

      await locking.acquire(key, { ownerId: "holder", expire: 30 });
      const released = sleep(holdMs).then(() =>
        locking.release(key, { ownerId: "holder" })
      );
      const started = Date.now();
      const waited = await locking.execute(key, async () => Date.now() - started);
      await released;

      expect(waited).toBeGreaterThanOrEqual(holdMs - 100);
      expect(await keys(`medusa_lock:${key}`)).toEqual([]);

      await locking.acquire(key, { ownerId: "holder", expire: 30 });
      const timedOut = Date.now();
      await expect(locking.execute(key, async () => undefined)).rejects.toThrow(
        "Timed-out acquiring lock."
      );
      expect(Date.now() - timedOut).toBeGreaterThanOrEqual(14_900);
      await locking.release(key, { ownerId: "holder" });
    });
  },
});
