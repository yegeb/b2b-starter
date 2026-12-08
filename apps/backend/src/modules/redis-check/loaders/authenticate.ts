import { LoaderOptions } from "@medusajs/framework/types";
import { MedusaError } from "@medusajs/framework/utils";
import Redis, { RedisOptions } from "ioredis";

/** Options of the Redis check module: the URL and TLS options of the providers. */
export type RedisCheckOptions = {
  redisUrl?: string;
  redisOptions?: RedisOptions;
};

/** The client calls that the check needs. */
export type RedisCheckClient = Pick<Redis, "connect" | "ping" | "disconnect">;

export type RedisClientFactory = (url: string, options: RedisOptions) => RedisCheckClient;

const createClient: RedisClientFactory = (url, options) => new Redis(url, options);

/** Milliseconds that the check waits for Redis before startup fails. */
export const REDIS_CHECK_TIMEOUT_MS = 10_000;

/**
 * Stop startup when the process cannot use the Redis of REDIS_URL (#121, #334).
 *
 * Medusa's Redis event bus, workflow engine and locking modules log a failed
 * connection, such as a missing or wrong password (NOAUTH), and start anyway.
 * The process then fails on its first event, workflow checkpoint or lock.
 * This sends one PING with the same URL and TLS options and throws when it
 * fails, so a misconfigured process stops before it serves a request.
 */
export async function authenticateRedis(
  options: RedisCheckOptions | undefined,
  create: RedisClientFactory = createClient
): Promise<void> {
  const url = options?.redisUrl;

  if (!url) {
    return;
  }

  const client = create(url, {
    ...options?.redisOptions,
    lazyConnect: true,
    // PING reports the refusal itself (for example NOAUTH).
    enableReadyCheck: false,
    connectTimeout: REDIS_CHECK_TIMEOUT_MS,
    commandTimeout: REDIS_CHECK_TIMEOUT_MS,
    maxRetriesPerRequest: 0,
    enableOfflineQueue: false,
    retryStrategy: () => null,
  });

  try {
    await client.connect();
    await client.ping();
  } catch (error) {
    // The message names the reply (for example NOAUTH), never the URL.
    const reason = error instanceof Error ? error.message : String(error);

    throw new MedusaError(
      MedusaError.Types.UNEXPECTED_STATE,
      `Redis of REDIS_URL refused the startup check: ${reason}`
    );
  } finally {
    client.disconnect();
  }
}

export default async function authenticateRedisLoader({
  options,
}: LoaderOptions<RedisCheckOptions>): Promise<void> {
  await authenticateRedis(options);
}
