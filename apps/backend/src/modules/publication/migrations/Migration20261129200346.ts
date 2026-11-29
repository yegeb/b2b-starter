import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261129200346 extends Migration {
  override async up(): Promise<void> {
    // Publish state of the worker publisher (E3). Rows staged before this
    // migration start with no attempt and are due at once.
    this.addSql(
      `alter table if exists "publication_intent" add column if not exists "attempts" integer not null default 0, add column if not exists "next_attempt_at" timestamptz null, add column if not exists "last_attempt_at" timestamptz null, add column if not exists "claimed_by" text null, add column if not exists "claim_expires_at" timestamptz null, add column if not exists "last_error" text null, add column if not exists "message_id" text null;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_intent_due" ON "publication_intent" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop index if exists "IDX_publication_intent_due";`);
    this.addSql(
      `alter table if exists "publication_intent" drop column if exists "attempts", drop column if exists "next_attempt_at", drop column if exists "last_attempt_at", drop column if exists "claimed_by", drop column if exists "claim_expires_at", drop column if exists "last_error", drop column if exists "message_id";`
    );
  }
}
