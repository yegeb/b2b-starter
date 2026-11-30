import type { Context, IModuleService } from "@medusajs/framework/types";
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex";
import {
  generateEntityId,
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
} from "@medusajs/framework/utils";
import {
  CloudStorageBucket,
  createCloudStorageClient,
  type CloudStorageConfig,
} from "../../utils/cloud-storage";
import { ProductImageUpload, ProductImageUploadStatus } from "./models";
import {
  originalObjectKey,
  PRODUCT_IMAGE_TYPES,
  type ProductImageType,
} from "./originals";

export type ProductMediaModuleOptions = {
  /** See `src/utils/cloud-storage.ts`. */
  storage?: CloudStorageConfig;
};

export type ProductImageUploadRecord = {
  id: string;
  product_id: string;
  expected_media_version: number;
  status: ProductImageUploadStatus;
  content_type: ProductImageType;
  object_bucket: string;
  object_key: string;
  object_generation: string | null;
  size: number | null;
  created_by: string;
  stored_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type ReserveProductImageUploadInput = {
  product_id: string;
  content_type: ProductImageType;
  object_bucket: string;
  created_by: string;
};

export type MarkProductImageUploadStoredInput = {
  id: string;
  object_generation: string;
  size: number;
};

type UploadLogger = {
  info: (message: string) => void;
  warn: (message: string) => void;
};

const COLUMNS = `"id", "product_id", "expected_media_version", "status",
  "content_type", "object_bucket", "object_key", "object_generation", "size",
  "created_by", "stored_at", "created_at", "updated_at"`;

type Row = Omit<
  ProductImageUploadRecord,
  "stored_at" | "created_at" | "updated_at"
> & {
  stored_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
};

const toDate = (value: Date | string) =>
  value instanceof Date ? value : new Date(value);

const record = (row: Row): ProductImageUploadRecord => ({
  ...row,
  expected_media_version: Number(row.expected_media_version),
  size: row.size === null ? null : Number(row.size),
  stored_at: row.stored_at === null ? null : toDate(row.stored_at),
  created_at: toDate(row.created_at),
  updated_at: toDate(row.updated_at),
});

/**
 * The key of the transaction-level advisory lock that serializes the media
 * versions of one product. The worker (I4) takes the same lock before it
 * publishes an upload of the product.
 */
export const productMediaLockKey = (productId: string) =>
  `product_media:${productId}`;

/**
 * Merchant product image uploads and the private originals bucket (CMPE 48A
 * task I1). The API reserves an upload, writes the original and marks the
 * upload stored. The image function (I3) and the worker (I4) follow.
 */
class ProductMediaModuleService extends MedusaService({
  ProductImageUpload,
}) {
  protected readonly logger_: UploadLogger;
  protected readonly storage_: CloudStorageConfig | undefined;
  protected originals_: CloudStorageBucket | undefined;
  /** Medusa calls these hooks when the application starts and stops. */
  readonly __hooks: NonNullable<IModuleService["__hooks"]>;

  constructor(
    container: Record<string, unknown>,
    options: ProductMediaModuleOptions = {}
  ) {
    super(...arguments);
    this.logger_ = container.logger as UploadLogger;
    this.storage_ = options.storage;
    this.__hooks = {
      onApplicationStart: async () => this.logConfiguration_(),
    };
  }

  /**
   * The private bucket of the originals, or undefined when the environment
   * names no bucket. The client starts at the first use.
   */
  get originals(): CloudStorageBucket | undefined {
    const bucket = this.storage_?.buckets.originals;
    if (!bucket) {
      return undefined;
    }
    this.originals_ ??= new CloudStorageBucket(
      createCloudStorageClient(this.storage_!.client),
      bucket
    );
    return this.originals_;
  }

  protected logConfiguration_() {
    const bucket = this.storage_?.buckets.originals;
    if (!bucket) {
      this.logger_.info(
        "Product image uploads disabled: CLOUD_STORAGE_ORIGINALS_BUCKET is not set."
      );
      return;
    }
    this.logger_.info(
      `Product image uploads target bucket=${bucket} ` +
        `emulator=${this.storage_?.client.emulatorHost ? "yes" : "no"}`
    );
  }

  /**
   * Insert an `uploading` row with the next media version of the product.
   *
   * A transaction-level advisory lock on the product serializes this insert
   * with the other reservations of the same product, so two concurrent
   * uploads get different versions. The unique index on the product and the
   * version also rejects a duplicate.
   */
  @InjectManager()
  async reserveProductImageUpload(
    input: ReserveProductImageUploadInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.reserveProductImageUpload_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async reserveProductImageUpload_(
    input: ReserveProductImageUploadInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    if (!PRODUCT_IMAGE_TYPES.includes(input.content_type)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `content_type must be ${PRODUCT_IMAGE_TYPES.join(" or ")}`
      );
    }
    for (const name of ["object_bucket", "created_by"] as const) {
      if (typeof input[name] !== "string" || !input[name].trim()) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `${name} is required`
        );
      }
    }
    const id = generateEntityId(undefined, "imgup");
    const objectKey = originalObjectKey({
      product_id: input.product_id,
      upload_id: id,
      content_type: input.content_type,
    });
    const manager = sharedContext.transactionManager!;
    await manager.execute(
      "SELECT pg_advisory_xact_lock(hashtextextended(?, 0))",
      [productMediaLockKey(input.product_id)]
    );
    const [row]: Row[] = await manager.execute(
      `INSERT INTO "product_image_upload" ("id", "product_id",
         "expected_media_version", "status", "content_type", "object_bucket",
         "object_key", "created_by")
       SELECT ?, ?, COALESCE(MAX("expected_media_version"), 0) + 1, ?, ?, ?, ?, ?
       FROM "product_image_upload"
       WHERE "product_id" = ?
       RETURNING ${COLUMNS}`,
      [
        id,
        input.product_id,
        ProductImageUploadStatus.UPLOADING,
        input.content_type,
        input.object_bucket,
        objectKey,
        input.created_by,
        input.product_id,
      ]
    );
    return record(row);
  }

  /**
   * Record the stored original of an `uploading` row and make it `pending`.
   * Throws when the row is not `uploading`.
   */
  @InjectManager()
  async markProductImageUploadStored(
    input: MarkProductImageUploadStoredInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.markProductImageUploadStored_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async markProductImageUploadStored_(
    input: MarkProductImageUploadStoredInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    if (!/^[0-9]+$/.test(input.object_generation)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "object_generation must be a decimal generation number"
      );
    }
    if (!Number.isSafeInteger(input.size) || input.size < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "size must be a positive integer"
      );
    }
    const [row]: Row[] = await sharedContext.transactionManager!.execute(
      `UPDATE "product_image_upload" SET
         "status" = ?,
         "object_generation" = ?,
         "size" = ?,
         "stored_at" = now(),
         "updated_at" = now()
       WHERE "id" = ? AND "status" = ? AND "deleted_at" IS NULL
       RETURNING ${COLUMNS}`,
      [
        ProductImageUploadStatus.PENDING,
        input.object_generation,
        input.size,
        input.id,
        ProductImageUploadStatus.UPLOADING,
      ]
    );
    if (!row) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Product image upload ${input.id} is not uploading`
      );
    }
    return record(row);
  }

  /**
   * Delete an `uploading` row. A stored upload stays. Returns whether a row
   * was deleted.
   */
  @InjectManager()
  async discardProductImageUpload(
    id: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.discardProductImageUpload_(id, sharedContext);
  }

  @InjectTransactionManager()
  protected async discardProductImageUpload_(
    id: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    const rows: { id: string }[] =
      await sharedContext.transactionManager!.execute(
        `DELETE FROM "product_image_upload"
         WHERE "id" = ? AND "status" = ?
         RETURNING "id"`,
        [id, ProductImageUploadStatus.UPLOADING]
      );
    return rows.length > 0;
  }
}

export default ProductMediaModuleService;
