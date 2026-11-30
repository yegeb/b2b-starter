import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261130101505 extends Migration {
  override async up(): Promise<void> {
    // Notification fan-out and routing failures (N1). A row that an earlier
    // release staged is its own business event.
    this.addSql(
      `alter table if exists "publication_intent" drop constraint if exists "publication_intent_status_check";`
    );
    this.addSql(
      `alter table if exists "publication_intent" add column if not exists "business_event_id" text null;`
    );
    this.addSql(
      `update "publication_intent" set "business_event_id" = "event_id" where "business_event_id" is null;`
    );
    this.addSql(
      `alter table if exists "publication_intent" alter column "business_event_id" set not null;`
    );
    this.addSql(
      `alter table if exists "publication_intent" add constraint "publication_intent_status_check" check("status" in ('pending', 'published', 'failed', 'unrouted'));`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_intent_business_event_id" ON "publication_intent" ("business_event_id");`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `alter table if exists "publication_intent" drop constraint if exists "publication_intent_status_check";`
    );
    // The earlier release has no routing state. A failed row keeps the
    // routing failure terminal and visible for review.
    this.addSql(
      `update "publication_intent" set "status" = 'failed' where "status" = 'unrouted';`
    );
    this.addSql(
      `drop index if exists "IDX_publication_intent_business_event_id";`
    );
    this.addSql(
      `alter table if exists "publication_intent" drop column if exists "business_event_id";`
    );
    this.addSql(
      `alter table if exists "publication_intent" add constraint "publication_intent_status_check" check("status" in ('pending', 'published', 'failed'));`
    );
  }
}
