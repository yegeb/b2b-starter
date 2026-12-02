import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PeerCertificate } from "node:tls";
import { buildDatabaseDriverOptions } from "../database-tls";

const CA = [
  "-----BEGIN CERTIFICATE-----",
  "MIIBfTCCASOgAwIBAgIUWm0test0nly0fixture0nly0fixture0wCgYIKoZIzj0E",
  "-----END CERTIFICATE-----",
  "",
].join("\n");

// The fields of a peer certificate that tls.checkServerIdentity reads.
function certificate(subjectaltname: string): PeerCertificate {
  return { subject: { CN: "server" }, subjectaltname } as unknown as PeerCertificate;
}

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
      connection: {
        ssl: { ca: CA, rejectUnauthorized: true, checkServerIdentity: expect.any(Function) },
      },
    });
  });

  // Issue #183: for an IP host, pg gives Node.js no host to check, and Node.js
  // checks the certificate against localhost.
  it.each([
    ["an IP address", "10.10.0.10", "IP Address:10.10.0.10, DNS:b2b-postgres"],
    ["a host name", "db.internal", "DNS:db.internal"],
    ["an IPv6 address", "[fd00::10]", "IP Address:FD00:0:0:0:0:0:0:10"],
  ])("checks the certificate against the URL host when it is %s", (_kind, host, altnames) => {
    const path = join(dir, "ca.crt");
    writeFileSync(path, CA);
    const check = buildDatabaseDriverOptions({
      DATABASE_CA_CERT_FILE: path,
      DATABASE_URL: `postgres://b2b_app:pw@${host}:5432/medusa`,
    })!.connection.ssl.checkServerIdentity;

    // pg passes no server name for an IP address, so Node.js asks about localhost.
    expect(check("localhost", certificate(altnames))).toBeUndefined();
    expect(check("localhost", certificate("IP Address:10.10.0.99, DNS:localhost"))).toMatchObject({
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    });
  });

  it.each([undefined, "", "not a url", "postgres:///medusa"])(
    "stops at startup when DATABASE_URL names no host (%j)",
    (url) => {
      const path = join(dir, "ca.crt");
      writeFileSync(path, CA);

      expect(() => buildDatabaseDriverOptions({ DATABASE_CA_CERT_FILE: path, DATABASE_URL: url })).toThrow(
        "DATABASE_URL must name the database host when DATABASE_CA_CERT_FILE is set"
      );
    }
  );

  it("trims the setting before it reads the file", () => {
    const path = join(dir, "ca.crt");
    writeFileSync(path, CA);

    expect(
      buildDatabaseDriverOptions({
        DATABASE_CA_CERT_FILE: ` ${path} `,
        DATABASE_URL: "postgres://b2b_app:pw@10.10.0.10:5432/medusa",
      })?.connection.ssl.ca
    ).toBe(CA);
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

  it.each([
    "sslmode=disable",
    "sslmode=require",
    "SSLMODE=no-verify",
    "ssl=false",
    "ssl=0",
    "connect_timeout=5&ssl=true",
    "sslrootcert=/tmp/other.crt",
    "sslcert=/tmp/c.crt",
    "sslkey=/tmp/c.key",
  ])(
    "refuses %s in DATABASE_URL, which would replace the verified TLS settings",
    (param) => {
      const path = join(dir, "ca.crt");
      writeFileSync(path, CA);

      expect(() =>
        buildDatabaseDriverOptions({
          DATABASE_CA_CERT_FILE: path,
          DATABASE_URL: `postgres://b2b_app:pw@10.10.0.10:5432/medusa?${param}`,
        })
      ).toThrow(
        "Remove the ssl, sslmode, sslcert, sslkey and sslrootcert parameters from DATABASE_URL when DATABASE_CA_CERT_FILE is set"
      );
    }
  );
});
