import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261129174944 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "publication_reconciliation_checkpoint" drop constraint if exists "publication_reconciliation_checkpoint_source_unique";`
    );
    this.addSql(
      `alter table if exists "publication_intent" drop constraint if exists "publication_intent_event_id_unique";`
    );
    this.addSql(
      `create table if not exists "publication_intent" ("id" text not null, "event_id" text not null, "topic" text check ("topic" in ('notifications', 'quote-documents')) not null, "kind" text check ("kind" in ('approval.requested', 'order.placed')) not null, "envelope" jsonb not null, "status" text check ("status" in ('pending', 'published')) not null default 'pending', "published_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "publication_intent_pkey" primary key ("id"));`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_intent_deleted_at" ON "publication_intent" ("deleted_at") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_publication_intent_event_id_unique" ON "publication_intent" ("event_id");`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_intent_status" ON "publication_intent" ("status") WHERE deleted_at IS NULL;`
    );

    this.addSql(
      `create table if not exists "publication_reconciliation_checkpoint" ("id" text not null, "source" text not null, "reconciled_until" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "publication_reconciliation_checkpoint_pkey" primary key ("id"));`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_publication_reconciliation_checkpoint_deleted_at" ON "publication_reconciliation_checkpoint" ("deleted_at") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_publication_reconciliation_checkpoint_source_unique" ON "publication_reconciliation_checkpoint" ("source");`
    );

    // The reconciliation pass covers the transitions that commit after this
    // migration. Records committed before it get no publication intent.
    this.addSql(
      `insert into "publication_reconciliation_checkpoint" ("id", "source", "reconciled_until") values ('pubchk_approval_requested', 'approval.requested', now()), ('pubchk_order_placed', 'order.placed', now()) on conflict ("source") do nothing;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "publication_intent" cascade;`);

    this.addSql(
      `drop table if exists "publication_reconciliation_checkpoint" cascade;`
    );
  }
}
