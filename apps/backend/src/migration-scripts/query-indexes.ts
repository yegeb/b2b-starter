import { MedusaContainer } from "@medusajs/framework";
import {
  ContainerRegistrationKeys,
  MedusaError,
} from "@medusajs/framework/utils";

/**
 * Indexes on tables that this application reads but does not own (#302).
 *
 * The tables belong to the Order Module or to module links, so no migration
 * of a module of this application can create them: a module migration runs
 * before the link tables exist. `medusa db:migrate` runs this script once,
 * after the module migrations and the link synchronization. The link
 * synchronization keeps an index that its link definition does not name.
 *
 * Each statement is idempotent, so an interrupted run can start again. A
 * plain CREATE INDEX blocks the writes to its table while it builds: on the
 * 6 December data (115,000 rows in `order_cart`) that is well under a second.
 */
export const QUERY_INDEXES = [
  {
    table: "order_change_action",
    // The Order Module reads an order change with its actions through a left
    // join on `order_change_id` without a `deleted_at` condition, so the
    // partial index of the module cannot serve it. Each read of a quote or
    // an order change scanned the whole table.
    sql: `CREATE INDEX IF NOT EXISTS "IDX_b2b_order_change_action_order_change_id" ON "order_change_action" ("order_change_id")`,
  },
  {
    table: "order_cart",
    // The publication reconciliation pass reads the new order markers in
    // `created_at` order every minute
    // (src/workflows/publication/sources.ts). Without this index each page
    // scanned and sorted the whole table.
    sql: `CREATE INDEX IF NOT EXISTS "IDX_b2b_order_cart_created_at_id" ON "order_cart" ("created_at", "id") WHERE "deleted_at" IS NULL`,
  },
  {
    table: "cart_cart_approval_approval",
    // The same pass reads the new approval markers in the same order.
    sql: `CREATE INDEX IF NOT EXISTS "IDX_b2b_cart_approval_created_at_id" ON "cart_cart_approval_approval" ("created_at", "id") WHERE "deleted_at" IS NULL`,
  },
] as const;

export default async function queryIndexes({
  container,
}: {
  container: MedusaContainer;
}) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER);
  const pg = container.resolve(ContainerRegistrationKeys.PG_CONNECTION);

  for (const { table, sql } of QUERY_INDEXES) {
    const { rows } = await pg.raw("SELECT to_regclass(?) AS oid", [table]);
    if (!rows[0]?.oid) {
      throw new MedusaError(
        MedusaError.Types.NOT_FOUND,
        `Table ${table} does not exist, so its query index cannot be created`
      );
    }
    await pg.raw(sql);
  }
  logger.info(`Ensured ${QUERY_INDEXES.length} query indexes`);
}
