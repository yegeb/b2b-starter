import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261130133356 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "search_refresh_checkpoint" drop constraint if exists "search_refresh_checkpoint_source_unique";`);
    this.addSql(`create table if not exists "search_refresh_checkpoint" ("id" text not null, "source" text not null, "checked_until" timestamptz not null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "search_refresh_checkpoint_pkey" primary key ("id"));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_search_refresh_checkpoint_deleted_at" ON "search_refresh_checkpoint" ("deleted_at") WHERE deleted_at IS NULL;`);
    this.addSql(`CREATE UNIQUE INDEX IF NOT EXISTS "IDX_search_refresh_checkpoint_source_unique" ON "search_refresh_checkpoint" ("source");`);
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "search_refresh_checkpoint" cascade;`);
  }

}
