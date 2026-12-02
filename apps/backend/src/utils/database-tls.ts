import { readFileSync } from "node:fs";
import { MedusaError } from "@medusajs/framework/utils";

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
 */

export type DatabaseDriverOptions = {
  connection: {
    ssl: {
      ca: string;
      rejectUnauthorized: true;
    };
  };
};

type Env = Record<string, string | undefined>;

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

export function buildDatabaseDriverOptions(env: Env = process.env): DatabaseDriverOptions | undefined {
  const path = env.DATABASE_CA_CERT_FILE?.trim();

  if (!path) {
    return undefined;
  }

  let ca: string;

  try {
    ca = readFileSync(path, "utf8");
  } catch (error) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `DATABASE_CA_CERT_FILE names a file that cannot be read: ${path} (${(error as Error).message})`
    );
  }

  if (!PEM_CERTIFICATE.test(ca)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `DATABASE_CA_CERT_FILE does not contain a PEM certificate: ${path}`
    );
  }

  if (/sslmode=/i.test(env.DATABASE_URL ?? "")) {
    // The pg client lets sslmode in the connection string replace the ssl
    // object, which could turn verification off.
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "Remove sslmode from DATABASE_URL when DATABASE_CA_CERT_FILE is set"
    );
  }

  return {
    connection: {
      ssl: {
        ca,
        rejectUnauthorized: true,
      },
    },
  };
}
