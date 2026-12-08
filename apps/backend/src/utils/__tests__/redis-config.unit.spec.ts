import { buildRedisConfig, LOCK_WAIT_TIMEOUT_SECONDS } from "../redis-config";

const REDIS_URL = "redis://redis.test:6379/0";

describe("buildRedisConfig", () => {
  it.each([{}, { REDIS_URL: "" }, { REDIS_URL: "   " }])(
    "leaves Medusa defaults in place without a usable REDIS_URL (%j)",
    (env) => {
      expect(buildRedisConfig(env)).toEqual({
        projectConfig: {},
        modules: {},
      });
    }
  );

  it("points the session store at REDIS_URL", () => {
    expect(buildRedisConfig({ REDIS_URL }).projectConfig).toEqual({ redisUrl: REDIS_URL });
  });

  it("registers the Redis event bus with bounded retries and five parallel jobs", () => {
    const { event_bus } = buildRedisConfig({ REDIS_URL }).modules;

    expect(event_bus).toEqual({
      resolve: "@medusajs/medusa/event-bus-redis",
      options: {
        redisUrl: REDIS_URL,
        jobOptions: {
          attempts: 3,
          backoff: { type: "exponential", delay: 1000 },
          removeOnComplete: true,
          removeOnFail: { age: 604800, count: 1000 },
        },
        workerOptions: { concurrency: 5 },
      },
    });
  });

  it("registers the Redis workflow engine under options.redis", () => {
    const { workflows } = buildRedisConfig({ REDIS_URL }).modules;

    expect(workflows).toEqual({
      resolve: "@medusajs/medusa/workflow-engine-redis",
      options: { redis: { redisUrl: REDIS_URL } },
    });
  });

  it("registers the Redis locking provider as the default with a 15 s lock wait", () => {
    const { locking } = buildRedisConfig({ REDIS_URL }).modules;

    expect(locking).toEqual({
      resolve: "@medusajs/medusa/locking",
      options: {
        waitLockingTimeout: 15,
        providers: [
          {
            resolve: "@medusajs/medusa/locking-redis",
            id: "locking-redis",
            is_default: true,
            options: { redisUrl: REDIS_URL, waitLockingTimeout: 15 },
          },
        ],
      },
    });
  });

  it("keeps the lock wait above the provider default and below the load balancer timeout", () => {
    // The Redis provider waits 5 s by default. The load balancer of the
    // cluster ends a request after 30 s, and the request needs time after the
    // wait.
    expect(LOCK_WAIT_TIMEOUT_SECONDS).toBeGreaterThan(5);
    expect(LOCK_WAIT_TIMEOUT_SECONDS).toBeLessThanOrEqual(20);
  });

  it("trims whitespace around REDIS_URL", () => {
    expect(buildRedisConfig({ REDIS_URL: `  ${REDIS_URL}\n` }).projectConfig.redisUrl).toBe(
      REDIS_URL
    );
  });
});

describe("medusa-config.ts", () => {
  const loadConfig = (env: Record<string, string | undefined>) => {
    const saved = { ...process.env };
    Object.assign(process.env, env);
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) {
        delete process.env[name];
      }
    }
    try {
      let config: any;
      jest.isolateModules(() => {
        config = require("../../../medusa-config");
      });
      return config;
    } finally {
      process.env = saved;
    }
  };

  it("keeps the in-process providers when REDIS_URL is unset", () => {
    const config = loadConfig({ REDIS_URL: undefined });

    expect(config.projectConfig.redisUrl).toBeUndefined();
    expect(config.modules.event_bus.resolve).toBe("@medusajs/medusa/event-bus-local");
    expect(config.modules.workflows.resolve).toBe("@medusajs/medusa/workflow-engine-inmemory");
    expect(config.modules.locking.options?.providers).toBeUndefined();
  });

  it("uses Redis for sessions, events, workflows and locks when REDIS_URL is set", () => {
    const config = loadConfig({ REDIS_URL });

    expect(config.projectConfig.redisUrl).toBe(REDIS_URL);
    expect(config.modules.event_bus.resolve).toBe("@medusajs/medusa/event-bus-redis");
    expect(config.modules.event_bus.options.redisUrl).toBe(REDIS_URL);
    expect(config.modules.workflows.resolve).toBe("@medusajs/medusa/workflow-engine-redis");
    expect(config.modules.workflows.options.redis.redisUrl).toBe(REDIS_URL);
    expect(config.modules.locking.options.providers).toEqual([
      expect.objectContaining({
        resolve: "@medusajs/medusa/locking-redis",
        id: "locking-redis",
        is_default: true,
        options: expect.objectContaining({ waitLockingTimeout: 15 }),
      }),
    ]);
     expect(config.modules.redis_check).toEqual({
      resolve: "./modules/redis-check",
      options: { redisUrl: REDIS_URL },
    });
  });

  it("checks Redis at startup only when REDIS_URL is set", () => {
    expect(loadConfig({ REDIS_URL: undefined }).modules.redis_check).toBeUndefined();
  });

  it("keeps the custom business modules registered next to the Redis providers", () => {
    const config = loadConfig({ REDIS_URL });

    expect(Object.keys(config.modules)).toEqual(
      expect.arrayContaining(["company", "quote", "approval", "event_bus", "workflows", "locking"])
    );
  });

  it.each([
    ["server", { workerMode: "server", admin: { disable: false } }],
    ["worker", { workerMode: "worker", admin: { disable: true } }],
    [undefined, { workerMode: "shared", admin: { disable: false } }],
  ])("selects the role from MEDUSA_WORKER_MODE=%s", (mode, expected) => {
    const config = loadConfig({ REDIS_URL, MEDUSA_WORKER_MODE: mode });

    expect(config.projectConfig.workerMode).toBe(expected.workerMode);
    expect(config.admin.disable).toBe(expected.admin.disable);
  });

  it("refuses to start with an unknown MEDUSA_WORKER_MODE", () => {
    expect(() => loadConfig({ MEDUSA_WORKER_MODE: "wroker" })).toThrow(/MEDUSA_WORKER_MODE/);
  });
});
