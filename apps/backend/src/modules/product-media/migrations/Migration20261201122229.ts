import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261201122229 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`alter table if exists "product_image_upload" drop constraint if exists "product_image_upload_status_check";`);

    this.addSql(`alter table if exists "product_image_upload" add column if not exists "processed_at" timestamptz null, add column if not exists "result_generation" text null, add column if not exists "processing_error_code" text null, add column if not exists "processing_error" text null, add column if not exists "superseded_by" text null, add column if not exists "thumbnail_url" text null, add column if not exists "image_url" text null;`);
    this.addSql(`alter table if exists "product_image_upload" add constraint "product_image_upload_status_check" check("status" in ('uploading', 'pending', 'published', 'failed', 'superseded'));`);
    this.addSql(`CREATE INDEX IF NOT EXISTS "IDX_product_image_upload_pending_id" ON "product_image_upload" ("id") WHERE status = 'pending' AND deleted_at IS NULL;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table if exists "product_image_upload" drop constraint if exists "product_image_upload_status_check";`);

    this.addSql(`drop index if exists "IDX_product_image_upload_pending_id";`);
    this.addSql(`alter table if exists "product_image_upload" drop column if exists "processed_at", drop column if exists "result_generation", drop column if exists "processing_error_code", drop column if exists "processing_error", drop column if exists "superseded_by", drop column if exists "thumbnail_url", drop column if exists "image_url";`);

    this.addSql(`alter table if exists "product_image_upload" add constraint "product_image_upload_status_check" check("status" in ('uploading', 'pending'));`);
  }

}
