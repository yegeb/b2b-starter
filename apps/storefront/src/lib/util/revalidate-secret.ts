import "server-only"

import { createHash, timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"

/**
 * The secret of the revalidation route: REVALIDATE_SECRET, or the content of
 * the file that REVALIDATE_SECRET_FILE names (the Secret Manager file that
 * the CSI driver mounts in the cluster). The file is read on each call, so a
 * new secret version applies without a restart. Returns null when neither is
 * set, or the value is empty.
 */
export async function readRevalidateSecret(
  env: Record<string, string | undefined> = process.env
): Promise<string | null> {
  const file = env.REVALIDATE_SECRET_FILE?.trim()
  const value = file
    ? await readFile(file, "utf8").catch(() => "")
    : env.REVALIDATE_SECRET ?? ""
  const secret = value.trim()

  return secret ? secret : null
}

/** Compares two secrets in constant time, also when their lengths differ. */
export function secretMatches(presented: string, secret: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest()

  return (
    presented.length > 0 && timingSafeEqual(digest(presented), digest(secret))
  )
}
