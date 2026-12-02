import { readFileSync } from "node:fs";
import { MedusaError } from "@medusajs/framework/utils";

const PEM_CERTIFICATE = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/;

/**
 * Read the PEM CA certificate that the setting `name` names. Return undefined
 * when the setting is unset or blank. Stop at startup when the file cannot be
 * read or holds no PEM certificate, so a service never falls back to an
 * unverified connection.
 */
export function readCaCertificate(name: string, value: string | undefined): string | undefined {
  const path = value?.trim();

  if (!path) {
    return undefined;
  }

  let ca: string;

  try {
    ca = readFileSync(path, "utf8");
  } catch (error) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${name} names a file that cannot be read: ${path} (${(error as Error).message})`
    );
  }

  if (!PEM_CERTIFICATE.test(ca)) {
    throw new MedusaError(MedusaError.Types.INVALID_DATA, `${name} does not contain a PEM certificate: ${path}`);
  }

  return ca;
}
