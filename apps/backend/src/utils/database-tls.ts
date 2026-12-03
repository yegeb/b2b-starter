import { checkServerIdentity, type PeerCertificate } from "node:tls";
import { MedusaError } from "@medusajs/framework/utils";
import { readCaCertificate } from "./ca-certificate";

/**
 * Verified TLS to PostgreSQL (G4 decision in
 * docs/project/implementation-plan/07-foundation.md).
 *
 * Medusa 2.22.7 has two database loaders. The module loader in
 * `@medusajs/utils` uses TLS without certificate verification for any URL that
 * is not local. The shared connection loader in `@medusajs/framework` uses no
 * TLS unless `projectConfig.databaseDriverOptions` sets it. Medusa passes
 * `databaseDriverOptions` to both loaders, so one explicit setting gives every
 * connection the same verified TLS.
 *
 * `DATABASE_CA_CERT_FILE` names a PEM file with the CA certificate that issued
 * the server certificate. When it is set, every connection uses TLS, verifies
 * the server certificate against that CA only and checks that the certificate
 * names the host of `DATABASE_URL`. When it is unset or blank, this returns
 * undefined and Medusa keeps its own behavior, so local development and the CI
 * suites do not change.
 *
 * The host check is explicit. For a host that is an IP address, `pg` 8.16.3
 * gives `tls.connect` neither a server name nor the host, so Node.js would
 * check the certificate against its default host, `localhost`, and refuse the
 * certificate of the real server (issue #183). `checkServerIdentity` checks
 * the certificate against the host of `DATABASE_URL` instead, for an IP
 * address and for a host name.
 */

export type DatabaseDriverOptions = {
  connection: {
    ssl: {
      ca: string;
      rejectUnauthorized: true;
      checkServerIdentity: (servername: string, cert: PeerCertificate) => Error | undefined;
    };
  };
};

type Env = Record<string, string | undefined>;

export function buildDatabaseDriverOptions(env: Env = process.env): DatabaseDriverOptions | undefined {
  const ca = readCaCertificate("DATABASE_CA_CERT_FILE", env.DATABASE_CA_CERT_FILE);

  if (!ca) {
    return undefined;
  }

  if (/[?&](ssl|sslmode|sslcert|sslkey|sslrootcert)=/i.test(env.DATABASE_URL ?? "")) {
    // The pg client lets these parameters of the connection string replace
    // the ssl object, which could turn verification off.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Remove the ssl, sslmode, sslcert, sslkey and sslrootcert parameters from DATABASE_URL when DATABASE_CA_CERT_FILE is set"
    );
  }

  const host = databaseHost(env.DATABASE_URL);

  return {
    connection: {
      ssl: {
        ca,
        rejectUnauthorized: true,
        checkServerIdentity: (_servername, cert) => checkServerIdentity(host, cert),
      },
    },
  };
}

// The host of DATABASE_URL, without the brackets of an IPv6 address.
function databaseHost(url: string | undefined): string {
  let host = "";

  try {
    host = new URL(url ?? "").hostname.replace(/^\[(.*)\]$/, "$1");
  } catch {
    // Reported below.
  }

  if (!host) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "DATABASE_URL must name the database host when DATABASE_CA_CERT_FILE is set"
    );
  }

  return host;
}
