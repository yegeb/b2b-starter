import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * Indexes for the reads of the approvals and the approval status of a cart
 * (#302).
 *
 * The approval workflows, the cart completion hook and the store approval
 * routes filter `approval` and `approval_status` by `cart_id`. Without an
 * index each of these reads scanned the whole table: in the trial-max
 * deployment of 6 December, 42,000 rows a read, about 7 to 9 ms of
 * PostgreSQL CPU each.
 */
export class Migration20261207130720 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_approval_cart_id" ON "approval" ("cart_id") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_approval_status_cart_id" ON "approval_status" ("cart_id") WHERE deleted_at IS NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`DROP INDEX IF EXISTS "IDX_approval_status_cart_id";`);
    this.addSql(`DROP INDEX IF EXISTS "IDX_approval_cart_id";`);
  }
}
