import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261129190925 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "publication_reconciliation_checkpoint" add column if not exists "covered_from" timestamptz null;`
    );

    // The previous migration seeded each checkpoint when it installed the
    // module. That time is the coverage start: a pass never reads a commit
    // marker created before it, also inside the overlap.
    this.addSql(
      `update "publication_reconciliation_checkpoint" set "covered_from" = "created_at" where "covered_from" is null and "id" in ('pubchk_approval_requested', 'pubchk_order_placed');`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "publication_reconciliation_checkpoint" drop column if exists "covered_from";`
    );
  }
}
