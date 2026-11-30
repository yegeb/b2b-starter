import { Migration } from "@medusajs/framework/mikro-orm/migrations";

/**
 * Sent quote revisions (CMPE 48A task Q1).
 *
 * Adds the reviewed edit version to `quote` and the `quote_revision` table.
 * Each row is the frozen snapshot of one merchant send and the outbox row of
 * its `quote.document.requested` message. A trigger refuses any update of the
 * frozen columns, so only the outbox state of a revision can change.
 */
export class Migration20261130103004 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "quote" add column if not exists "edit_version" integer not null default 0, add column if not exists "edit_fingerprint" text null;`
    );

    this.addSql(
      `create table if not exists "quote_revision" ("id" text not null, "revision" integer not null, "from_status" text check ("from_status" in ('pending_merchant', 'customer_rejected')) not null, "edit_version" integer not null, "snapshot" jsonb not null, "snapshot_hash" text not null, "event_id" text not null, "topic" text check ("topic" in ('quote-documents')) not null, "kind" text check ("kind" in ('quote.document.requested')) not null, "envelope" jsonb not null, "status" text check ("status" in ('pending', 'published', 'failed')) not null default 'pending', "published_at" timestamptz null, "failed_at" timestamptz null, "attempts" integer not null default 0, "next_attempt_at" timestamptz null, "last_attempt_at" timestamptz null, "claimed_by" text null, "claim_expires_at" timestamptz null, "last_error" text null, "message_id" text null, "quote_id" text not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "quote_revision_pkey" primary key ("id"));`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_revision_quote_id" ON "quote_revision" ("quote_id") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_revision_deleted_at" ON "quote_revision" ("deleted_at") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_revision_quote_id_revision_unique" ON "quote_revision" ("quote_id", "revision");`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_quote_revision_event_id_unique" ON "quote_revision" ("event_id");`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_quote_revision_due" ON "quote_revision" ("status", "next_attempt_at") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `alter table if exists "quote_revision" drop constraint if exists "quote_revision_quote_id_foreign";`
    );
    this.addSql(
      `alter table if exists "quote_revision" add constraint "quote_revision_quote_id_foreign" foreign key ("quote_id") references "quote" ("id") on update cascade;`
    );

    // A sent revision is immutable. Only the outbox state, the soft delete
    // and `updated_at` can change.
    this.addSql(`create or replace function "quote_revision_frozen"() returns trigger language plpgsql as $$
begin
  if new."id" is distinct from old."id"
    or new."quote_id" is distinct from old."quote_id"
    or new."revision" is distinct from old."revision"
    or new."from_status" is distinct from old."from_status"
    or new."edit_version" is distinct from old."edit_version"
    or new."snapshot" is distinct from old."snapshot"
    or new."snapshot_hash" is distinct from old."snapshot_hash"
    or new."event_id" is distinct from old."event_id"
    or new."topic" is distinct from old."topic"
    or new."kind" is distinct from old."kind"
    or new."envelope" is distinct from old."envelope"
    or new."created_at" is distinct from old."created_at" then
    raise exception 'quote_revision % is a sent revision. Its snapshot and intent cannot change.', old."id"
      using errcode = 'check_violation';
  end if;
  return new;
end;
$$;`);
    this.addSql(
      `drop trigger if exists "quote_revision_frozen" on "quote_revision";`
    );
    this.addSql(
      `create trigger "quote_revision_frozen" before update on "quote_revision" for each row execute function "quote_revision_frozen"();`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "quote_revision" cascade;`);
    this.addSql(`drop function if exists "quote_revision_frozen"();`);
    this.addSql(
      `alter table if exists "quote" drop column if exists "edit_version", drop column if exists "edit_fingerprint";`
    );
  }
}
