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
import type { Storage } from "@google-cloud/storage";
import {
  CloudStorageBucket,
  cloudStorageObjectUrl,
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
  /** Set when the write or the completion failed and the original can exist. */
  failed_at: Date | null;
  failure: string | null;
  /** When the worker ended a `pending` row (I4). */
  processed_at: Date | null;
  result_generation: string | null;
  processing_error_code: string | null;
  processing_error: string | null;
  superseded_by: string | null;
  thumbnail_url: string | null;
  image_url: string | null;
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

export type MarkProductImageUploadFailedInput = {
  id: string;
  /** The error message. The row keeps its first 1,000 characters. */
  failure: string;
};

export type ListPendingProductImageUploadsInput = {
  /** Return only rows with a greater `id`, for the next page. */
  after_id?: string;
  take: number;
};

export type MarkProductImageUploadPublishedInput = {
  id: string;
  result_generation: string;
  thumbnail_url: string;
  image_url: string;
};

export type MarkProductImageUploadProcessingFailedInput = {
  id: string;
  /** The generation of the result object, or null when none was read. */
  result_generation: string | null;
  code: string;
  /** The reason. The row keeps its first 1,000 characters. */
  reason: string;
};

export type MarkProductImageUploadSupersededInput = {
  id: string;
  superseded_by: string;
};

export type ListUnsettledProductImageUploadsInput = {
  /** Rows whose `failed_at` is at least this old qualify. */
  settle_after_ms: number;
  /** Rows whose `created_at` is at least this old qualify. */
  abandon_after_ms: number;
  /** Return only rows with a greater `id`, for the next page. */
  after_id?: string;
  take: number;
};

/** The longest `failure` that a row keeps. */
export const PRODUCT_IMAGE_UPLOAD_FAILURE_MAX_LENGTH = 1_000;

type UploadLogger = {
  info: (message: string) => void;
  warn: (message: string) => void;
};

const COLUMNS = `"id", "product_id", "expected_media_version", "status",
  "content_type", "object_bucket", "object_key", "object_generation", "size",
  "created_by", "stored_at", "failed_at", "failure", "processed_at",
  "result_generation", "processing_error_code", "processing_error",
  "superseded_by", "thumbnail_url", "image_url", "created_at", "updated_at"`;

type Row = Omit<
  ProductImageUploadRecord,
  "stored_at" | "failed_at" | "processed_at" | "created_at" | "updated_at"
> & {
  stored_at: Date | string | null;
  failed_at: Date | string | null;
  processed_at: Date | string | null;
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
  failed_at: row.failed_at === null ? null : toDate(row.failed_at),
  processed_at: row.processed_at === null ? null : toDate(row.processed_at),
  created_at: toDate(row.created_at),
  updated_at: toDate(row.updated_at),
});

/**
 * The lock key of the media of one product. The API takes it as a
 * transaction-level advisory lock to serialize the media versions of the
 * product. The worker (I4) takes it with the Locking Module while it decides
 * on and publishes an upload of the product, so two passes never publish to
 * the same product at the same time.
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
  protected client_: Storage | undefined;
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
    this.originals_ ??= new CloudStorageBucket(this.client(), bucket);
    return this.originals_;
  }

  /**
   * The buckets that the worker reads to publish processed images (I4): the
   * private results and the public catalog of the derivatives. Undefined
   * unless the environment names both buckets.
   */
  get processedImages():
    | {
        results: CloudStorageBucket;
        catalog: CloudStorageBucket;
        /** The public URL of a catalog object. */
        catalogUrl: (key: string) => string;
      }
    | undefined {
    const { imageResults, catalog } = this.storage_?.buckets ?? {};
    if (!imageResults || !catalog) {
      return undefined;
    }
    const client = this.storage_!.client;
    return {
      results: new CloudStorageBucket(this.client(), imageResults),
      catalog: new CloudStorageBucket(this.client(), catalog),
      catalogUrl: (key) => cloudStorageObjectUrl(client, catalog, key),
    };
  }

  protected client(): Storage {
    this.client_ ??= createCloudStorageClient(this.storage_!.client);
    return this.client_;
  }

  protected logConfiguration_() {
    const { imageResults, catalog } = this.storage_?.buckets ?? {};
    this.logger_.info(
      imageResults && catalog
        ? `Processed product images publish from results bucket=${imageResults} catalog=${catalog}`
        : "Processed product images are not published: CLOUD_STORAGE_IMAGE_RESULTS_BUCKET and CLOUD_STORAGE_CATALOG_BUCKET are not both set."
    );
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
   * Record that the write or the completion of an `uploading` row failed in
   * a way that can leave the original. The row stays `uploading` with
   * `failed_at` and `failure`, and the worker settles it later. Throws when
   * the row is not `uploading`.
   */
  @InjectManager()
  async markProductImageUploadFailed(
    input: MarkProductImageUploadFailedInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.markProductImageUploadFailed_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async markProductImageUploadFailed_(
    input: MarkProductImageUploadFailedInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    const failure = (input.failure?.trim() || "Unknown error").slice(
      0,
      PRODUCT_IMAGE_UPLOAD_FAILURE_MAX_LENGTH
    );
    const [row]: Row[] = await sharedContext.transactionManager!.execute(
      `UPDATE "product_image_upload" SET
         "failed_at" = now(),
         "failure" = ?,
         "updated_at" = now()
       WHERE "id" = ? AND "status" = ? AND "deleted_at" IS NULL
       RETURNING ${COLUMNS}`,
      [failure, input.id, ProductImageUploadStatus.UPLOADING]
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
   * The `uploading` rows that the worker settles, in `id` order: each row
   * whose `failed_at` is at least `settle_after_ms` old, and each row created
   * at least `abandon_after_ms` ago. The database clock measures both ages.
   */
  @InjectManager()
  async listUnsettledProductImageUploads(
    input: ListUnsettledProductImageUploadsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord[]> {
    for (const name of ["settle_after_ms", "abandon_after_ms"] as const) {
      if (!Number.isSafeInteger(input[name]) || input[name] < 0) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          `${name} must be a non-negative integer`
        );
      }
    }
    if (!Number.isSafeInteger(input.take) || input.take < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "take must be a positive integer"
      );
    }
    const rows: Row[] = await sharedContext.manager!.execute(
      `SELECT ${COLUMNS} FROM "product_image_upload"
       WHERE "status" = ? AND "deleted_at" IS NULL
         AND ("failed_at" <= now() - CAST(? AS double precision) * interval '1 millisecond'
           OR "created_at" <= now() - CAST(? AS double precision) * interval '1 millisecond')
         AND "id" > ?
       ORDER BY "id"
       LIMIT ?`,
      [
        ProductImageUploadStatus.UPLOADING,
        input.settle_after_ms,
        input.abandon_after_ms,
        input.after_id ?? "",
        input.take,
      ]
    );
    return rows.map(record);
  }

  /** One upload row, or undefined when it does not exist. */
  @InjectManager()
  async getProductImageUpload(
    id: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord | undefined> {
    const [row]: Row[] = await sharedContext.manager!.execute(
      `SELECT ${COLUMNS} FROM "product_image_upload"
       WHERE "id" = ? AND "deleted_at" IS NULL`,
      [id]
    );
    return row && record(row);
  }

  /**
   * The `pending` rows whose result the worker reads (I4), in `id` order.
   */
  @InjectManager()
  async listPendingProductImageUploads(
    input: ListPendingProductImageUploadsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord[]> {
    if (!Number.isSafeInteger(input.take) || input.take < 1) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "take must be a positive integer"
      );
    }
    const rows: Row[] = await sharedContext.manager!.execute(
      `SELECT ${COLUMNS} FROM "product_image_upload"
       WHERE "status" = ? AND "deleted_at" IS NULL AND "id" > ?
       ORDER BY "id"
       LIMIT ?`,
      [ProductImageUploadStatus.PENDING, input.after_id ?? "", input.take]
    );
    return rows.map(record);
  }

  /**
   * The uploads of a product with a higher `expected_media_version` than
   * `version`, newest first (I4).
   */
  @InjectManager()
  async listNewerProductImageUploads(
    productId: string,
    version: number,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord[]> {
    const rows: Row[] = await sharedContext.manager!.execute(
      `SELECT ${COLUMNS} FROM "product_image_upload"
       WHERE "product_id" = ? AND "expected_media_version" > ?
         AND "deleted_at" IS NULL
       ORDER BY "expected_media_version" DESC`,
      [productId, version]
    );
    return rows.map(record);
  }

  /**
   * Record that the worker published a `pending` row to its product (I4).
   * Throws when the row is not `pending`.
   */
  @InjectManager()
  async markProductImageUploadPublished(
    input: MarkProductImageUploadPublishedInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.endPendingUpload_(
      input.id,
      {
        status: ProductImageUploadStatus.PUBLISHED,
        result_generation: input.result_generation,
        thumbnail_url: input.thumbnail_url,
        image_url: input.image_url,
      },
      sharedContext
    );
  }

  /**
   * Record that a `pending` row gets no catalog image (I4). Throws when the
   * row is not `pending`.
   */
  @InjectManager()
  async markProductImageUploadProcessingFailed(
    input: MarkProductImageUploadProcessingFailedInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(input.code)) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "code must be an upper-case failure code"
      );
    }
    return this.endPendingUpload_(
      input.id,
      {
        status: ProductImageUploadStatus.FAILED,
        result_generation: input.result_generation,
        processing_error_code: input.code,
        processing_error: (input.reason?.trim() || input.code).slice(
          0,
          PRODUCT_IMAGE_UPLOAD_FAILURE_MAX_LENGTH
        ),
      },
      sharedContext
    );
  }

  /**
   * Record that a newer upload replaced a `pending` row before it published
   * (I4). Throws when the row is not `pending`.
   */
  @InjectManager()
  async markProductImageUploadSuperseded(
    input: MarkProductImageUploadSupersededInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.endPendingUpload_(
      input.id,
      {
        status: ProductImageUploadStatus.SUPERSEDED,
        superseded_by: input.superseded_by,
      },
      sharedContext
    );
  }

  /**
   * Return a row that the worker ended to `pending`, for the compensation of
   * a publication whose product update failed (I4). Throws when the row is
   * not `published`.
   */
  @InjectManager()
  async restoreProductImageUploadPending(
    id: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    return this.restoreProductImageUploadPending_(id, sharedContext);
  }

  @InjectTransactionManager()
  protected async restoreProductImageUploadPending_(
    id: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    const [row]: Row[] = await sharedContext.transactionManager!.execute(
      `UPDATE "product_image_upload" SET
         "status" = ?,
         "processed_at" = NULL,
         "result_generation" = NULL,
         "thumbnail_url" = NULL,
         "image_url" = NULL,
         "updated_at" = now()
       WHERE "id" = ? AND "status" = ? AND "deleted_at" IS NULL
       RETURNING ${COLUMNS}`,
      [
        ProductImageUploadStatus.PENDING,
        id,
        ProductImageUploadStatus.PUBLISHED,
      ]
    );
    if (!row) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Product image upload ${id} is not published`
      );
    }
    return record(row);
  }

  @InjectTransactionManager()
  protected async endPendingUpload_(
    id: string,
    fields: {
      status: ProductImageUploadStatus;
      result_generation?: string | null;
      processing_error_code?: string;
      processing_error?: string;
      superseded_by?: string;
      thumbnail_url?: string;
      image_url?: string;
    },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ProductImageUploadRecord> {
    if (
      fields.result_generation != null &&
      !/^[0-9]+$/.test(fields.result_generation)
    ) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "result_generation must be a decimal generation number"
      );
    }
    const [row]: Row[] = await sharedContext.transactionManager!.execute(
      `UPDATE "product_image_upload" SET
         "status" = ?,
         "processed_at" = now(),
         "result_generation" = ?,
         "processing_error_code" = ?,
         "processing_error" = ?,
         "superseded_by" = ?,
         "thumbnail_url" = ?,
         "image_url" = ?,
         "updated_at" = now()
       WHERE "id" = ? AND "status" = ? AND "deleted_at" IS NULL
       RETURNING ${COLUMNS}`,
      [
        fields.status,
        fields.result_generation ?? null,
        fields.processing_error_code ?? null,
        fields.processing_error ?? null,
        fields.superseded_by ?? null,
        fields.thumbnail_url ?? null,
        fields.image_url ?? null,
        id,
        ProductImageUploadStatus.PENDING,
      ]
    );
    if (!row) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Product image upload ${id} is not pending`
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
