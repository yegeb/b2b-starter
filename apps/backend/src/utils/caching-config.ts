import { MedusaError, Modules } from "@medusajs/framework/utils";
import { buildRedisTlsOptions, type RedisTlsOptions } from "./redis-config";

/**
 * Caching Module configuration for Medusa 2.22.7 (#305).
 *
 * Medusa core already marks its hot reads with a `cache` option of
 * `query.graph`: the publishable API key of every store request, store
 * product and variant lists with their calculated prices, the region and the
 * store of the pricing context, and the regions, variants, price sets,
 * shipping options and promotions that the cart workflows read. Those options
 * do nothing until the Caching Module is registered and the `caching` feature
 * flag is on. This builder does both when `CACHE_REDIS_URL` or
 * `CACHE_REDIS_PORT` names a cache server.
 *
 * Company data stays separate. The cache key is a hash of the whole query
 * input: filters and the pricing context, which holds the region, the currency
 * and the buyer's customer groups. Company prices come from price lists of the
 * company's customer group, so two companies never share a priced entry. No
 * core query that carries a `cache` option reads company, employee, spending
 * limit, approval or quote data. The authorization and spending limit checks
 * of this backend pass no `cache` option, so they always read PostgreSQL.
 *
 * The module clears entries by entity tags on every module event, in the
 * process that emits the event: at once and again two seconds later. It
 * queues no event bus job for that (#338): see
 * src/modules/caching/in-process-invalidation.ts. The Redis provider keeps
 * the entries in one Redis, so a clear reaches every API pod.
 *
 * Memory: the cache must never fill the Redis of sessions, events, workflows
 * and locks, which refuses writes when it is full (`noeviction`). So the cache
 * needs its own Redis server with its own `maxmemory`, and this builder
 * refuses a `CACHE_REDIS_URL` that names the server of `REDIS_URL`. When the
 * cache server is full, the provider's writes fail and requests read
 * PostgreSQL. Entries expire after `CACHE_TTL_SECONDS`, which also bounds the
 * time that an entry can stay stale when a write races a read.
 *
 * `MEDUSA_FF_CACHING=false` turns the cache off in a process without a new
 * configuration: Medusa reads that variable before the project's flags.
 */

/**
 * What Medusa resolves for the Caching Module and its Redis provider. The
 * module is Medusa's Caching Module with in-process invalidation: see
 * src/modules/caching/index.ts.
 */
export const CACHING_PACKAGES = {
  module: "./src/modules/caching",
  redisProvider: "@medusajs/medusa/caching-redis",
} as const;

/** The ID of the Redis caching provider. Medusa registers it as `lp_caching-redis`. */
export const CACHING_REDIS_PROVIDER_ID = "caching-redis";

/** Prefix of every cache key, so that the cache keys are easy to count and remove. */
export const CACHE_KEY_PREFIX = "b2b:cache:";

/**
 * Default lifetime of a cache entry, in seconds. Events clear entries when
 * their data changes, so the lifetime only bounds the memory of unused entries
 * and the stale time after a write that races a read. Medusa's default of one
 * hour is too long for that.
 */
export const DEFAULT_CACHE_TTL_SECONDS = 300;

/** The longest lifetime that `CACHE_TTL_SECONDS` accepts, in seconds. */
export const MAX_CACHE_TTL_SECONDS = 3600;

export type CachingRuntimeConfig = {
  /** Spread into `defineConfig({ featureFlags })`. Empty when the cache is off. */
  featureFlags: { caching?: boolean };
  /** Spread into `defineConfig({ modules })`. Empty when the cache is off. */
  modules: Record<string, Record<string, unknown>>;
};

/**
 * Build the Caching Module settings from the environment.
 *
 * The cache server comes from `CACHE_REDIS_URL`, or from `CACHE_REDIS_PORT`:
 * then the cache server runs on the host of `REDIS_URL` on that port, with
 * the same password and TLS. The cluster uses the port, so the password stays
 * in the one secret of `REDIS_URL`.
 *
 * With neither set, this returns empty fragments: no Caching Module is
 * registered and every query reads PostgreSQL, as before.
 */
export function buildCachingConfig(
  env: Record<string, string | undefined> = process.env
): CachingRuntimeConfig {
  const cacheUrl = resolveCacheRedisUrl(env);

  if (!cacheUrl) {
    return { featureFlags: {}, modules: {} };
  }

  assertSeparateCacheServer(cacheUrl, env.REDIS_URL?.trim());

  const ttl = parseCacheTtl(env.CACHE_TTL_SECONDS);
  // The cache server uses the same CA as the shared Redis.
  const redisOptions: RedisTlsOptions | undefined = buildRedisTlsOptions(cacheUrl, env);

  return {
    featureFlags: { caching: true },
    modules: {
      [Modules.CACHING]: {
        resolve: CACHING_PACKAGES.module,
        options: {
          // Medusa 2.22.7 constructs a module provider with the options of its
          // module, as for locking (see redis-config.ts). The provider reads
          // its default lifetime from here; its loader reads the connection
          // and the prefix from the provider options below.
          ttl,
          providers: [
            {
              resolve: CACHING_PACKAGES.redisProvider,
              id: CACHING_REDIS_PROVIDER_ID,
              is_default: true,
              options: {
                redisUrl: cacheUrl,
                ...(redisOptions ? { redisOptions } : {}),
                prefix: CACHE_KEY_PREFIX,
                ttl,
              },
            },
          ],
        },
      },
    },
  };
}

/**
 * The URL of the cache server: `CACHE_REDIS_URL`, or `REDIS_URL` with the port
 * of `CACHE_REDIS_PORT`. Undefined when the cache is off.
 */
export function resolveCacheRedisUrl(
  env: Record<string, string | undefined> = process.env
): string | undefined {
  const cacheUrl = env.CACHE_REDIS_URL?.trim();
  const cachePort = env.CACHE_REDIS_PORT?.trim();

  if (cacheUrl && cachePort) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Set CACHE_REDIS_URL or CACHE_REDIS_PORT, not both"
    );
  }

  if (cacheUrl) {
    return cacheUrl;
  }

  if (!cachePort) {
    return undefined;
  }

  const port = Number(cachePort);

  if (!/^\d+$/.test(cachePort) || port < 1 || port > 65535) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CACHE_REDIS_PORT must be a TCP port number"
    );
  }

  const redisUrl = env.REDIS_URL?.trim();

  if (!redisUrl) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CACHE_REDIS_PORT needs REDIS_URL, whose host, password and TLS the cache server shares"
    );
  }

  redisServer(redisUrl, "REDIS_URL");
  const url = new URL(redisUrl);
  url.port = String(port);
  return url.toString();
}

/** Parse `CACHE_TTL_SECONDS`: a whole number of seconds from 1 to 3600. */
export function parseCacheTtl(value: string | undefined): number {
  const trimmed = value?.trim();

  if (!trimmed) {
    return DEFAULT_CACHE_TTL_SECONDS;
  }

  const ttl = Number(trimmed);

  if (!/^\d+$/.test(trimmed) || ttl < 1 || ttl > MAX_CACHE_TTL_SECONDS) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `CACHE_TTL_SECONDS must be a whole number of seconds from 1 to ${MAX_CACHE_TTL_SECONDS}`
    );
  }

  return ttl;
}

/**
 * Refuse a cache URL that names the Redis server of sessions, events,
 * workflows and locks. A different database number on the same server shares
 * its memory limit, so only the host and the port count.
 */
export function assertSeparateCacheServer(
  cacheUrl: string,
  redisUrl: string | undefined
): void {
  const cache = redisServer(cacheUrl, "CACHE_REDIS_URL");

  if (!redisUrl) {
    return;
  }

  if (cache === redisServer(redisUrl, "REDIS_URL")) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "CACHE_REDIS_URL must name a separate Redis server from REDIS_URL, so that the cache can never fill the memory of sessions, events, workflows and locks"
    );
  }
}

/** The lowercase `host:port` of a Redis URL. The default port is 6379. */
function redisServer(url: string, name: string): string {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `${name} is not a valid URL`);
  }

  if (!/^rediss?:$/i.test(parsed.protocol)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} must use redis:// or rediss://`
    );
  }

  return `${parsed.hostname.toLowerCase()}:${parsed.port || "6379"}`;
}
