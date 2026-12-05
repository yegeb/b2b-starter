import { MedusaError } from "@medusajs/framework/utils";

/**
 * Size of the PostgreSQL connection pool of one Medusa process (#238).
 *
 * Medusa 2.22.7 shares one knex pool among the modules of a process. Without
 * `projectConfig.databaseDriverOptions.pool.max`, knex allows ten
 * connections. The deployment runs many API pods against one PostgreSQL VM,
 * so each sizing profile sets `DATABASE_POOL_MAX` in the backend ConfigMap.
 * The API pods, the worker and the migration Job at the HPA maximum must stay
 * below `max_connections` (infra/README.md, "Sizing profiles").
 *
 * Unset or blank, this returns undefined and Medusa keeps the knex default,
 * so local development and the CI suites do not change.
 */

export type DatabasePoolOptions = { max: number };

type Env = Record<string, string | undefined>;

export function buildDatabasePoolOptions(env: Env = process.env): DatabasePoolOptions | undefined {
  const raw = env.DATABASE_POOL_MAX?.trim();

  if (!raw) {
    return undefined;
  }

  if (!/^[1-9][0-9]*$/.test(raw) || Number(raw) > 100) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `DATABASE_POOL_MAX must be a whole number from 1 to 100. Got: ${raw}`
    );
  }

  return { max: Number(raw) };
}
