import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261130102740 extends Migration {
  override async up(): Promise<void> {
    this.addSql(
      `alter table if exists "product_image_upload" drop constraint if exists "product_image_upload_object_key_unique";`
    );
    this.addSql(
      `alter table if exists "product_image_upload" drop constraint if exists "product_image_upload_product_version_unique";`
    );
    this.addSql(
      `create table if not exists "product_image_upload" ("id" text not null, "product_id" text not null, "expected_media_version" integer not null, "status" text check ("status" in ('uploading', 'pending')) not null default 'uploading', "content_type" text check ("content_type" in ('image/jpeg', 'image/png')) not null, "object_bucket" text not null, "object_key" text not null, "object_generation" text null, "size" integer null, "created_by" text not null, "stored_at" timestamptz null, "created_at" timestamptz not null default now(), "updated_at" timestamptz not null default now(), "deleted_at" timestamptz null, constraint "product_image_upload_pkey" primary key ("id"));`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_image_upload_deleted_at" ON "product_image_upload" ("deleted_at") WHERE deleted_at IS NULL;`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_product_image_upload_product_version_unique" ON "product_image_upload" ("product_id", "expected_media_version");`
    );
    this.addSql(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_product_image_upload_object_key_unique" ON "product_image_upload" ("object_key");`
    );
  }

  override async down(): Promise<void> {
    this.addSql(`drop table if exists "product_image_upload" cascade;`);
  }
}
