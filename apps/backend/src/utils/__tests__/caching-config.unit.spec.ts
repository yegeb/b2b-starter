import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  assertSeparateCacheServer,
  buildCachingConfig,
  CACHE_KEY_PREFIX,
  DEFAULT_CACHE_TTL_SECONDS,
  parseCacheTtl,
  resolveCacheRedisUrl,
} from "../caching-config";

const REDIS_URL = "redis://:shared-secret@redis.test:6379/0";
const CACHE_REDIS_URL = "redis://:cache-secret@redis.test:6380/0";

describe("buildCachingConfig", () => {
  it.each([{}, { CACHE_REDIS_URL: "" }, { CACHE_REDIS_URL: "  " }, { REDIS_URL }])(
    "registers no cache without a usable CACHE_REDIS_URL (%j)",
    (env) => {
      expect(buildCachingConfig(env)).toEqual({ featureFlags: {}, modules: {} });
    }
  );

  it("registers the Caching Module with the Redis provider and turns the flag on", () => {
    expect(buildCachingConfig({ REDIS_URL, CACHE_REDIS_URL })).toEqual({
      featureFlags: { caching: true },
      modules: {
        caching: {
          resolve: "@medusajs/medusa/caching",
          options: {
            ttl: DEFAULT_CACHE_TTL_SECONDS,
            providers: [
              {
                resolve: "@medusajs/medusa/caching-redis",
                id: "caching-redis",
                is_default: true,
                options: {
                  redisUrl: CACHE_REDIS_URL,
                  prefix: CACHE_KEY_PREFIX,
                  ttl: DEFAULT_CACHE_TTL_SECONDS,
                },
              },
            ],
          },
        },
      },
    });
  });

  it("keeps the default lifetime short", () => {
    // Events clear changed entries. The lifetime bounds the stale time after a
    // write that races a read, so it stays at a few minutes.
    expect(DEFAULT_CACHE_TTL_SECONDS).toBeLessThanOrEqual(600);
  });

  it("reads the lifetime from CACHE_TTL_SECONDS", () => {
    const { modules } = buildCachingConfig({ CACHE_REDIS_URL, CACHE_TTL_SECONDS: "60" });
    const options = modules.caching.options as any;

    expect(options.ttl).toBe(60);
    expect(options.providers[0].options.ttl).toBe(60);
  });

  it.each(["0", "-5", "1.5", "ten", "3601"])("refuses CACHE_TTL_SECONDS=%s", (value) => {
    expect(() => buildCachingConfig({ CACHE_REDIS_URL, CACHE_TTL_SECONDS: value })).toThrow(
      /CACHE_TTL_SECONDS/
    );
  });

  it.each([
    ["the same URL", REDIS_URL],
    ["another database number", "redis://:shared-secret@redis.test:6379/3"],
    ["the default port", "redis://:shared-secret@redis.test"],
    ["another letter case", "redis://:x@REDIS.test:6379"],
  ])("refuses a cache URL on the Redis server of REDIS_URL: %s", (_, cacheUrl) => {
    expect(() =>
      buildCachingConfig({ REDIS_URL: "redis://:shared-secret@redis.test", CACHE_REDIS_URL: cacheUrl })
    ).toThrow(/separate Redis server/);
  });

  it.each([
    ["the same server", "redis://:cache-secret@redis.test:6379"],
    ["an invalid URL", "not a url with cache-secret"],
  ])("never puts a password in an error: %s", (_, cacheUrl) => {
    let message = "";
    try {
      assertSeparateCacheServer(cacheUrl, REDIS_URL);
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).not.toBe("");
    expect(message).not.toContain("secret");
  });

  it("refuses a URL that is not a Redis URL", () => {
    expect(() => buildCachingConfig({ CACHE_REDIS_URL: "http://cache.test:6380" })).toThrow(
      /redis:\/\/ or rediss:\/\//
    );
  });

  describe("with REDIS_CA_CERT_FILE", () => {
    let dir: string;
    let caFile: string;

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "caching-config-"));
      caFile = join(dir, "ca.crt");
      writeFileSync(caFile, "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n");
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it("verifies the cache server certificate against the same CA", () => {
      const { modules } = buildCachingConfig({
        CACHE_REDIS_URL: "rediss://:cache-secret@redis.test:6380",
        REDIS_CA_CERT_FILE: caFile,
      });
      const provider = (modules.caching.options as any).providers[0];

      expect(provider.options.redisOptions).toEqual({
        tls: { ca: expect.stringContaining("BEGIN CERTIFICATE"), rejectUnauthorized: true },
      });
    });

    it("refuses a plaintext cache URL", () => {
      expect(() =>
        buildCachingConfig({
          CACHE_REDIS_URL: "redis://:cache-secret@redis.test:6380",
          REDIS_CA_CERT_FILE: caFile,
        })
      ).toThrow(/rediss:\/\//);
    });
  });
});

describe("CACHE_REDIS_PORT", () => {
  const TLS_REDIS_URL = "rediss://default:shared-secret@10.10.0.11:6379";

  it("runs the cache on the host of REDIS_URL with the same password and TLS", () => {
    expect(resolveCacheRedisUrl({ REDIS_URL: TLS_REDIS_URL, CACHE_REDIS_PORT: "6380" })).toBe(
      "rediss://default:shared-secret@10.10.0.11:6380"
    );
  });

  it("registers the cache server on that port", () => {
    const { modules } = buildCachingConfig({ REDIS_URL, CACHE_REDIS_PORT: " 6380 " });
    expect((modules.caching.options as any).providers[0].options.redisUrl).toBe(
      "redis://:shared-secret@redis.test:6380/0"
    );
  });

  it("refuses the port of REDIS_URL", () => {
    expect(() => buildCachingConfig({ REDIS_URL, CACHE_REDIS_PORT: "6379" })).toThrow(
      /separate Redis server/
    );
  });

  it.each(["0", "65536", "port", "6380.5"])("refuses CACHE_REDIS_PORT=%s", (port) => {
    expect(() => resolveCacheRedisUrl({ REDIS_URL, CACHE_REDIS_PORT: port })).toThrow(
      /CACHE_REDIS_PORT must be a TCP port number/
    );
  });

  it("needs REDIS_URL", () => {
    expect(() => resolveCacheRedisUrl({ CACHE_REDIS_PORT: "6380" })).toThrow(/needs REDIS_URL/);
  });

  it("refuses both CACHE_REDIS_URL and CACHE_REDIS_PORT", () => {
    expect(() =>
      resolveCacheRedisUrl({ REDIS_URL, CACHE_REDIS_URL, CACHE_REDIS_PORT: "6380" })
    ).toThrow(/not both/);
  });
});

describe("parseCacheTtl", () => {
  it.each([
    [undefined, DEFAULT_CACHE_TTL_SECONDS],
    ["", DEFAULT_CACHE_TTL_SECONDS],
    [" 120 ", 120],
    ["3600", 3600],
  ])("reads %j as %d seconds", (value, expected) => {
    expect(parseCacheTtl(value)).toBe(expected);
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

  it("registers no Caching Module and leaves the flag alone without CACHE_REDIS_URL", () => {
    const config = loadConfig({ REDIS_URL, CACHE_REDIS_URL: undefined });

    expect(config.modules.caching).toBeUndefined();
    expect(config.featureFlags.caching).toBeUndefined();
  });

  it("registers the Redis Caching Module next to the shared Redis providers", () => {
    const config = loadConfig({ REDIS_URL, CACHE_REDIS_URL });

    expect(config.featureFlags.caching).toBe(true);
    expect(config.modules.caching.resolve).toBe("@medusajs/medusa/caching");
    expect(config.modules.caching.options.providers[0].options.redisUrl).toBe(CACHE_REDIS_URL);
    // The shared Redis keeps sessions, events, workflows and locks.
    expect(config.projectConfig.redisUrl).toBe(REDIS_URL);
    expect(config.modules.event_bus.options.redisUrl).toBe(REDIS_URL);
  });
});
