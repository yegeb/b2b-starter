import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDatabaseDriverOptions } from "../database-tls";

const CA = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBfTCCASOgAwIBAgIUWm0test0nly0fixture0nly0fixture0wCgYIKoZIzj0E",
  "-----END CERTIFICATE-----",
  "",
].join("\n");

describe("buildDatabaseDriverOptions", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "database-tls-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it.each([{}, { DATABASE_CA_CERT_FILE: "" }, { DATABASE_CA_CERT_FILE: "   " }])(
    "leaves Medusa's TLS choice in place without a CA file (%j)",
    (env) => {
      expect(buildDatabaseDriverOptions(env)).toBeUndefined();
    }
  );

  it("verifies the server certificate against the CA file only", () => {
    const path = join(dir, "ca.crt");
    writeFileSync(path, CA);

    expect(
      buildDatabaseDriverOptions({
        DATABASE_CA_CERT_FILE: path,
        DATABASE_URL: "postgres://b2b_app:pw@10.10.0.10:5432/medusa",
      })
    ).toEqual({
      connection: { ssl: { ca: CA, rejectUnauthorized: true } },
    });
  });

  it("trims the setting before it reads the file", () => {
    const path = join(dir, "ca.crt");
    writeFileSync(path, CA);

    expect(buildDatabaseDriverOptions({ DATABASE_CA_CERT_FILE: ` ${path} ` })?.connection.ssl.ca).toBe(CA);
  });

  it("stops at startup when the CA file is missing", () => {
    const path = join(dir, "missing.crt");

    expect(() => buildDatabaseDriverOptions({ DATABASE_CA_CERT_FILE: path })).toThrow(
      `DATABASE_CA_CERT_FILE names a file that cannot be read: ${path}`
    );
  });

  it("stops at startup when the file holds no PEM certificate", () => {
    const path = join(dir, "ca.crt");
    writeFileSync(path, "not a certificate\n");

    expect(() => buildDatabaseDriverOptions({ DATABASE_CA_CERT_FILE: path })).toThrow(
      "DATABASE_CA_CERT_FILE does not contain a PEM certificate"
    );
  });

  it.each(["sslmode=disable", "sslmode=require", "SSLMODE=no-verify"])(
    "refuses %s in DATABASE_URL, which would replace the verified TLS settings",
    (param) => {
      const path = join(dir, "ca.crt");
      writeFileSync(path, CA);

      expect(() =>
        buildDatabaseDriverOptions({
          DATABASE_CA_CERT_FILE: path,
          DATABASE_URL: `postgres://b2b_app:pw@10.10.0.10:5432/medusa?${param}`,
        })
      ).toThrow("Remove sslmode from DATABASE_URL when DATABASE_CA_CERT_FILE is set");
    }
  );
});
