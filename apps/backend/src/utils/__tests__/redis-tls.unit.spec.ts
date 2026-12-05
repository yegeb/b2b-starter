import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildRedisConfig } from "../redis-config";

const CA = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBfTCCASOgAwIBAgIUWm0test0nly0fixture0nly0fixture0wCgYIKoZIzj0E",
  "-----END CERTIFICATE-----",
  "",
].join("\n");

const REDISS_URL = "rediss://default:pw@10.10.0.11:6379";
const TLS = { redisOptions: { tls: { ca: CA, rejectUnauthorized: true } } };

describe("buildRedisConfig with REDIS_CA_CERT_FILE", () => {
  let dir: string;
  let caFile: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "redis-tls-"));
    caFile = join(dir, "ca.crt");
    writeFileSync(caFile, CA);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("gives every Redis client verified TLS options", () => {
    const config = buildRedisConfig({ REDIS_URL: REDISS_URL, REDIS_CA_CERT_FILE: caFile });

    expect(config.projectConfig).toEqual({ redisUrl: REDISS_URL, ...TLS });
    expect(config.modules.event_bus.options).toEqual(expect.objectContaining({ redisUrl: REDISS_URL, ...TLS }));
    expect(config.modules.workflows.options).toEqual({ redis: { redisUrl: REDISS_URL, ...TLS } });
    expect((config.modules.locking.options as { providers: { options: unknown }[] }).providers[0].options).toEqual({
      redisUrl: REDISS_URL,
      ...TLS,
      waitLockingTimeout: 15,
    });
  });

  it.each([{}, { REDIS_CA_CERT_FILE: "" }, { REDIS_CA_CERT_FILE: "  " }])(
    "adds no TLS options without a CA file (%j)",
    (env) => {
      const config = buildRedisConfig({ REDIS_URL: REDISS_URL, ...env });

      expect(config.projectConfig).toEqual({ redisUrl: REDISS_URL });
      expect(config.modules.workflows.options).toEqual({ redis: { redisUrl: REDISS_URL } });
    }
  );

  it("refuses a plaintext redis:// URL with a CA file", () => {
    expect(() =>
      buildRedisConfig({ REDIS_URL: "redis://default:pw@10.10.0.11:6379", REDIS_CA_CERT_FILE: caFile })
    ).toThrow("REDIS_URL must use rediss:// when REDIS_CA_CERT_FILE is set");
  });

  it("stops at startup when the CA file is missing", () => {
    const missing = join(dir, "missing.crt");

    expect(() => buildRedisConfig({ REDIS_URL: REDISS_URL, REDIS_CA_CERT_FILE: missing })).toThrow(
      `REDIS_CA_CERT_FILE names a file that cannot be read: ${missing}`
    );
  });

  it("stops at startup when the file holds no PEM certificate", () => {
    writeFileSync(caFile, "not a certificate\n");

    expect(() => buildRedisConfig({ REDIS_URL: REDISS_URL, REDIS_CA_CERT_FILE: caFile })).toThrow(
      "REDIS_CA_CERT_FILE does not contain a PEM certificate"
    );
  });

  it("ignores the CA file while Redis is off", () => {
    expect(buildRedisConfig({ REDIS_CA_CERT_FILE: caFile })).toEqual({ projectConfig: {}, modules: {} });
  });
});
