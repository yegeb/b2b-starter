import { MedusaError, Modules } from "@medusajs/framework/utils";
import { readCaCertificate } from "./ca-certificate";

/** Key of the Redis startup check module (src/modules/redis-check). */
export const REDIS_CHECK_MODULE = "redis_check";

/**
 * Redis-backed runtime configuration for Medusa 2.22.7.
 *
 * Medusa only reads `projectConfig.redisUrl` and the Redis module options when
 * the application config sets them. The `REDIS_URL` environment variable alone
 * changes nothing on a self-hosted install (only Medusa Cloud reads it). This
 * builder turns `REDIS_URL` into the four settings that share one Redis:
 *
 * | Concern       | Module key / option                              | Provider package                         |
 * | ------------- | ------------------------------------------------ | ---------------------------------------- |
 * | HTTP sessions | `projectConfig.redisUrl`                         | connect-redis (inside `@medusajs/framework`) |
 * | Event bus     | `modules.event_bus` `options.redisUrl`           | `@medusajs/medusa/event-bus-redis`       |
 * | Workflows     | `modules.workflows` `options.redis.redisUrl`     | `@medusajs/medusa/workflow-engine-redis` |
 * | Locks         | `modules.locking` `options.providers[].options.redisUrl` | `@medusajs/medusa/locking-redis` |
 *
 * Role selection (`MEDUSA_WORKER_MODE=server|worker|shared`) is read by Medusa
 * itself and passed to every module, so it needs no setting here.
 */

/** Package names Medusa resolves for each Redis-backed provider. */
export const REDIS_PROVIDER_PACKAGES = {
  eventBus: "@medusajs/medusa/event-bus-redis",
  workflowEngine: "@medusajs/medusa/workflow-engine-redis",
  locking: "@medusajs/medusa/locking",
  lockingProvider: "@medusajs/medusa/locking-redis",
} as const;

/** The ID of the Redis locking provider. Medusa registers it as `lp_locking-redis`. */
export const REDIS_LOCKING_PROVIDER_ID = "locking-redis";

/**
 * Seconds that a Redis lock waits for a busy key before it fails (#255).
 *
 * Some Medusa core steps lock without their own wait, so the provider default
 * applies. That default is 5 s. `reserveInventoryStep` of the cart completion
 * locks each inventory item of the cart. When many buyers complete carts with
 * the same item, the later completions wait longer than 5 s. They then fail
 * with 409, although the item still has units or the shop would refuse them
 * cleanly as sold out. The longer wait lets these completions finish. It
 * stays well below the 30 s request timeout of the load balancer, so a
 * waiting request still gets its answer from the API. A completion that
 * still times out gets 409, which the client can retry.
 */
export const LOCK_WAIT_TIMEOUT_SECONDS = 15;

/**
 * Retry policy for event bus jobs. The module default is a single attempt, so a
 * failed subscriber is logged and never retried. Three attempts with exponential
 * backoff (1 s, then 2 s) bound the retries. BullMQ keeps failed jobs forever by
 * default, so the failed-job history is bounded by age and count.
 */
export const EVENT_BUS_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1000 },
  removeOnComplete: true,
  removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 },
} as const;

/**
 * Event bus jobs that the worker runs at the same time. BullMQ runs one job
 * at a time by default. Since the Caching Module (#322) subscribes to every
 * event, every event becomes a job, and one at a time the worker finished
 * about 250 jobs a second. Above 700 users the API emitted more (about 560 a
 * second at 1,200 users), so the queue grew until the shared Redis reached
 * its maxmemory after about 30 minutes and writes failed with HTTP 500
 * (fd807a0-fsceil2-hpa-ceiling-u1200-r1). The jobs wait mostly for Redis and
 * PostgreSQL, so five at a time, the database pool of the worker process
 * (DATABASE_POOL_MAX), keep up with that rate without queueing for a
 * connection.
 */
export const EVENT_BUS_WORKER_CONCURRENCY = 5;

/** ioredis options for a TLS connection that verifies the server certificate. */
export type RedisTlsOptions = { tls: { ca: string; rejectUnauthorized: true } };

export type RedisRuntimeConfig = {
  /** Spread into `defineConfig({ projectConfig })`. Empty when Redis is off. */
  projectConfig: { redisUrl?: string; redisOptions?: RedisTlsOptions };
  /** Spread into `defineConfig({ modules })`. Empty when Redis is off. */
  modules: Record<string, Record<string, unknown>>;
};

/**
 * Build the Redis settings from the environment.
 *
 * With `REDIS_URL` unset or blank, this returns empty fragments. Medusa then
 * keeps its in-process defaults: a memory session store, the local event bus,
 * the in-memory workflow engine and the in-memory locking provider. That is
 * correct for one process and breaks as soon as a second API or worker starts,
 * so every deployment with more than one process must set `REDIS_URL`.
 */
export function buildRedisConfig(
  env: Record<string, string | undefined> = process.env
): RedisRuntimeConfig {
  const redisUrl = env.REDIS_URL?.trim();

  if (!redisUrl) {
    return { projectConfig: {}, modules: {} };
  }

  const redisOptions = buildRedisTlsOptions(redisUrl, env);
  const tls = redisOptions ? { redisOptions } : {};

  return {
    projectConfig: { redisUrl, ...tls },
    modules: {
      [Modules.EVENT_BUS]: {
        resolve: REDIS_PROVIDER_PACKAGES.eventBus,
        options: {
          redisUrl,
          ...tls,
          jobOptions: EVENT_BUS_JOB_OPTIONS,
          workerOptions: { concurrency: EVENT_BUS_WORKER_CONCURRENCY },
        },
      },
      [Modules.WORKFLOW_ENGINE]: {
        resolve: REDIS_PROVIDER_PACKAGES.workflowEngine,
        options: {
          redis: { redisUrl, ...tls },
        },
      },
      // Stops startup when this Redis refuses the connection, for example
      // without its password: the providers above only log that. See
      // src/modules/redis-check/loaders/authenticate.ts.
      [REDIS_CHECK_MODULE]: {
        resolve: "./modules/redis-check",
        options: { redisUrl, ...tls },
      },
      [Modules.LOCKING]: {
        resolve: REDIS_PROVIDER_PACKAGES.locking,
        options: {
          // Medusa 2.22.7 constructs a module provider with the options of
          // its module, not with its own options: see `loadInternalModule` in
          // @medusajs/modules-sdk. Only the provider's loader, which opens the
          // Redis connection, reads `providers[].options`. So the provider
          // reads the wait from here. The provider options below keep the
          // same value for a release that passes them.
          waitLockingTimeout: LOCK_WAIT_TIMEOUT_SECONDS,
          providers: [
            {
              resolve: REDIS_PROVIDER_PACKAGES.lockingProvider,
              id: REDIS_LOCKING_PROVIDER_ID,
              is_default: true,
              options: {
                redisUrl,
                ...tls,
                waitLockingTimeout: LOCK_WAIT_TIMEOUT_SECONDS,
              },
            },
          ],
        },
      },
    },
  };
}

/**
 * Verified TLS to Redis (G4). `REDIS_CA_CERT_FILE` names a PEM file with the
 * CA certificate that issued the Redis server certificate. When it is set,
 * `REDIS_URL` must use `rediss://`, and every Redis client (sessions, event
 * bus, workflow engine and its pub/sub, locks) verifies the server
 * certificate against that CA and checks that it names the host of the URL.
 * When it is unset, the clients keep the TLS choice of the URL scheme.
 */
export function buildRedisTlsOptions(
  redisUrl: string,
  env: Record<string, string | undefined> = process.env
): RedisTlsOptions | undefined {
  const ca = readCaCertificate("REDIS_CA_CERT_FILE", env.REDIS_CA_CERT_FILE);

  if (!ca) {
    return undefined;
  }

  if (!/^rediss:\/\//i.test(redisUrl)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "REDIS_URL must use rediss:// when REDIS_CA_CERT_FILE is set"
    );
  }

  return { tls: { ca, rejectUnauthorized: true } };
}
