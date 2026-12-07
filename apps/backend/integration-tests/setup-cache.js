// With CACHE_REDIS_URL set, the suites run with the Redis Caching Module, as
// the cluster does. The runner resets the database between tests without
// module events, so the cache would keep entries of records that no longer
// exist, for example the store's default region. Remove the cache entries
// before each test, as a fresh database would have none.
//
// Only keys under the application's cache prefix are removed.

const cacheUrl = process.env.CACHE_REDIS_URL?.trim();

if (cacheUrl) {
  const Redis = require("ioredis");
  const { CACHE_KEY_PREFIX } = require("../src/utils/caching-config");

  let redis;

  const clearCache = async () => {
    let cursor = "0";
    do {
      const [next, keys] = await redis.scan(cursor, "MATCH", `${CACHE_KEY_PREFIX}*`, "COUNT", 1000);
      cursor = next;
      if (keys.length) {
        await redis.unlink(...keys);
      }
    } while (cursor !== "0");
  };

  beforeAll(async () => {
    redis = new Redis(cacheUrl);
    await clearCache();
  });

  beforeEach(clearCache);

  afterAll(async () => {
    await redis.quit();
  });
}
