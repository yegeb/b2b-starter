import { Migration } from "@medusajs/framework/mikro-orm/migrations";

export class Migration20261130131601 extends Migration {
  override async up(): Promise<void> {
    // The failure marker of an upload that the worker settles later, and an
    // index of the `uploading` rows that the worker reads. Existing rows get
    // null, so no data changes.
    this.addSql(
      `alter table if exists "product_image_upload" add column if not exists "failed_at" timestamptz null, add column if not exists "failure" text null;`
    );
    this.addSql(
      `CREATE INDEX IF NOT EXISTS "IDX_product_image_upload_uploading_id" ON "product_image_upload" ("id") WHERE status = 'uploading' AND deleted_at IS NULL;`
    );
  }

  override async down(): Promise<void> {
    this.addSql(
      `drop index if exists "IDX_product_image_upload_uploading_id";`
    );
    this.addSql(
      `alter table if exists "product_image_upload" drop column if exists "failed_at", drop column if exists "failure";`
    );
  }
}
