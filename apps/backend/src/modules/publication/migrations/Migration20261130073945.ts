import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261130073945 extends Migration {
  override async up(): Promise<void> {
    // Terminal failure state of the worker publisher (E4). Existing rows keep
    // their status, so no data changes.
    this.addSql(
      `alter table if exists "publication_intent" drop constraint if exists "publication_intent_status_check";`
    );
    this.addSql(
      `alter table if exists "publication_intent" add column if not exists "failed_at" timestamptz null;`
    );
    this.addSql(
      `alter table if exists "publication_intent" add constraint "publication_intent_status_check" check("status" in ('pending', 'published', 'failed'));`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "publication_intent" drop constraint if exists "publication_intent_status_check";`
    );
    // The earlier publisher has no terminal state. It retries these rows.
    this.addSql(
      `update "publication_intent" set "status" = 'pending', "next_attempt_at" = null where "status" = 'failed';`
    );
    this.addSql(
      `alter table if exists "publication_intent" drop column if exists "failed_at";`
    );
    this.addSql(
      `alter table if exists "publication_intent" add constraint "publication_intent_status_check" check("status" in ('pending', 'published'));`
    );
  }
}
