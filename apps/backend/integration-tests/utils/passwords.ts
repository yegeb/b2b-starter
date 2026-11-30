import { randomBytes } from "node:crypto";

/**
 * Returns a new random password for one test account, so the repository
 * contains no test password. In GitHub Actions, the runner masks the value
 * in the job log from this point on.
 */
export const generateTestPassword = (): string => {
  const password = randomBytes(24).toString("base64url");

  if (process.env.GITHUB_ACTIONS === "true") {
    process.stdout.write(`::add-mask::${password}\n`);
  }

  return password;
};
