import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { updateProductsWorkflow } from "@medusajs/core-flows";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  imageDerivativeKey,
  imageResultKey,
  PRODUCT_IMAGE_DERIVATIVES,
  PRODUCT_MEDIA_MODULE,
  productDerivativeKeyPrefix,
  publishedProductImages,
  type ProductMediaModuleService,
} from "../../../src/modules/product-media";
import {
  CLOUD_STORAGE_CATALOG_BUCKET_ENV,
  CLOUD_STORAGE_FILES_BUCKET_ENV,
  CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV,
  CLOUD_STORAGE_ORIGINALS_BUCKET_ENV,
  cloudStorageObjectUrl,
} from "../../../src/utils/cloud-storage";
import {
  discardProductImageUploadWorkflow,
  reconcileProductImageResults,
  reserveProductImageUploadWorkflow,
  type ProductImageResultReconciliationOptions,
} from "../../../src/workflows/product-media";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { JPEG_IMAGE, pngImage } from "../../utils/product-images";
import {
  createEmulatorBucket,
  EmulatorBucket,
  emulatorBucketName,
  requireLocalStorageEmulator,
} from "../../utils/storage-emulator";

/**
 * The worker reconciles image processing results with the catalog (CMPE 48A
 * task I4).
 *
 * The API stores each original through the I1 upload route on a local Cloud
 * Storage emulator. The suite then writes what the image function (I3)
 * writes for that original generation: two WebP derivatives in the catalog
 * bucket and one private result, each create-only. It runs the worker pass
 * itself, so it controls the order in which results arrive. The emulator
 * suite of the functions package covers the image function itself.
 */

jest.setTimeout(180_000);

const emulatorHost = requireLocalStorageEmulator();
const buckets = {
  originals: emulatorBucketName("i4-originals"),
  catalog: emulatorBucketName("i4-catalog"),
  files: emulatorBucketName("i4-files"),
  results: emulatorBucketName("i4-results"),
};
process.env[CLOUD_STORAGE_ORIGINALS_BUCKET_ENV] = buckets.originals;
process.env[CLOUD_STORAGE_CATALOG_BUCKET_ENV] = buckets.catalog;
process.env[CLOUD_STORAGE_FILES_BUCKET_ENV] = buckets.files;
process.env[CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV] = buckets.results;

const passwords = generateDemoPasswords();

/** A 1 x 1 lossy WebP. The worker checks the stored object, not the pixels. */
const WEBP_IMAGE = Buffer.from(
  "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=",
  "base64"
);

const md5 = (content: Buffer) =>
  createHash("md5").update(content).digest("base64");

const catalogUrl = (key: string) =>
  cloudStorageObjectUrl({ emulatorHost }, buckets.catalog, key);

type Upload = {
  id: string;
  product_id: string;
  expected_media_version: number;
  status: string;
  content_type: string;
  size: number;
  object_bucket: string;
  object_key: string;
  object_generation: string;
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let catalog: EmulatorBucket;
    let results: EmulatorBucket;
    let merchantToken: string;
    let productId: string;
    let seededImages: string[];
    let seededThumbnail: string | null;

    const productMedia = () =>
      getContainer().resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);

    /** Runs one worker pass over the pending uploads. */
    const reconcile = (options?: ProductImageResultReconciliationOptions) =>
      reconcileProductImageResults(getContainer(), options);

    /** The thumbnail and the image URLs of a product, in rank order. */
    const readProductMedia = async (id: string) => {
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const {
        data: [product],
      } = await query.graph({
        entity: "product",
        fields: ["thumbnail", "images.id", "images.url", "images.rank"],
        filters: { id },
      });
      return {
        thumbnail: product.thumbnail as string | null,
        images: [...(product.images ?? [])]
          .sort((a, b) => a!.rank - b!.rank)
          .map((image) => ({ id: image!.id, url: image!.url })),
      };
    };

    const productMediaState = async (id = productId) => {
      const { thumbnail, images } = await readProductMedia(id);
      return { thumbnail, images: images.map((image) => image.url) };
    };

    const productImages = async (id = productId) =>
      (await readProductMedia(id)).images;

    const uploadRow = async (id: string) =>
      (
        await dbConnection.raw(
          `SELECT * FROM "product_image_upload" WHERE "id" = ?`,
          [id]
        )
      ).rows[0];

    /** Stores an original through the I1 route and returns its upload. */
    const upload = async (
      body: Buffer = JPEG_IMAGE,
      contentType = "image/jpeg",
      product = productId
    ): Promise<Upload> => {
      const response = await api.post(
        `/admin/products/${product}/image-uploads`,
        body,
        {
          headers: {
            authorization: `Bearer ${merchantToken}`,
            "content-type": contentType,
          },
        }
      );
      expect(response.status).toBe(201);
      return response.data.product_image_upload;
    };

    /**
     * The catalog URLs of the derivatives of `upload`. The 1024 px derivative
     * is the thumbnail and the first image of the product.
     */
    const derivativeUrls = (upload: Upload) => ({
      thumbnail: catalogUrl(imageDerivativeKey(upload, 1024)),
      image: catalogUrl(imageDerivativeKey(upload, 1024)),
      small: catalogUrl(imageDerivativeKey(upload, 320)),
    });

    /**
     * Writes what the image function writes for the original of `upload`:
     * the derivatives, then the result. `change` edits the result first.
     */
    const deliverSucceededResult = async (
      upload: Upload,
      change: (result: any) => void = () => undefined
    ) => {
      const derivatives: Record<string, unknown>[] = [];
      for (const { maxDimension } of PRODUCT_IMAGE_DERIVATIVES) {
        const key = imageDerivativeKey(upload, maxDimension);
        const stored = await catalog.bucket.createObject(
          key,
          Readable.from([WEBP_IMAGE]),
          {
            contentType: "image/webp",
            cacheControl: "public, max-age=31536000, immutable",
            metadata: {
              product_id: upload.product_id,
              upload_id: upload.id,
              original_generation: upload.object_generation,
            },
          }
        );
        derivatives.push({
          max_dimension: maxDimension,
          bucket: buckets.catalog,
          key,
          generation: stored.generation,
          content_type: "image/webp",
          size: WEBP_IMAGE.length,
          width: 1,
          height: 1,
          md5_hash: md5(WEBP_IMAGE),
        });
      }
      const result = {
        version: 1,
        status: "succeeded",
        original: {
          bucket: upload.object_bucket,
          key: upload.object_key,
          generation: upload.object_generation,
          product_id: upload.product_id,
          upload_id: upload.id,
          content_type: upload.content_type,
          size: upload.size,
          width: 16,
          height: 16,
        },
        derivatives,
        event_id: `event-${upload.id}`,
        processed_at: new Date().toISOString(),
      };
      change(result);
      return writeResult(upload, result);
    };

    const deliverFailedResult = (upload: Upload, code: string, reason: string) =>
      writeResult(upload, {
        version: 1,
        status: "failed",
        original: {
          bucket: upload.object_bucket,
          key: upload.object_key,
          generation: upload.object_generation,
          product_id: upload.product_id,
          upload_id: upload.id,
          content_type: upload.content_type,
          size: upload.size,
        },
        failure: { code, reason },
        event_id: `event-${upload.id}`,
        processed_at: new Date().toISOString(),
      });

    const writeResult = (upload: Upload, result: unknown) =>
      results.bucket.createObject(
        imageResultKey(upload),
        Readable.from([Buffer.from(JSON.stringify(result))]),
        { contentType: "application/json", cacheControl: "no-store" }
      );

    const readUpload = async (upload: Upload) =>
      (
        await api.get(
          `/admin/products/${upload.product_id}/image-uploads/${upload.id}`,
          { headers: { authorization: `Bearer ${merchantToken}` } }
        )
      ).data.product_image_upload;

    const stats = (values: Partial<Record<string, number>>) => ({
      uploads: 0,
      published: 0,
      failed: 0,
      superseded: 0,
      deferred: 0,
      waiting: 0,
      errors: 0,
      ...values,
    });

    beforeAll(async () => {
      await createEmulatorBucket(buckets.originals);
      catalog = await createEmulatorBucket(buckets.catalog);
      await createEmulatorBucket(buckets.files);
      results = await createEmulatorBucket(buckets.results);
      store = await seedDemoStore(api, getContainer(), passwords);
      merchantToken = await store.token("merchant");
      productId = store.fixtures.storefront.product_id;
      const seeded = await productMediaState();
      seededImages = seeded.images;
      seededThumbnail = seeded.thumbnail;
    });

    afterAll(() => {
      for (const variable of [
        CLOUD_STORAGE_ORIGINALS_BUCKET_ENV,
        CLOUD_STORAGE_CATALOG_BUCKET_ENV,
        CLOUD_STORAGE_FILES_BUCKET_ENV,
        CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV,
      ]) {
        delete process.env[variable];
      }
    });

    it("publishes the result of the current upload through the product workflow", async () => {
      expect(seededImages.length).toBeGreaterThan(0);
      const seededWithIds = await productImages();
      const first = await upload();

      // No result yet: the upload waits, and the product keeps its images.
      expect(await reconcile()).toEqual(stats({ uploads: 1, waiting: 1 }));
      expect(await uploadRow(first.id)).toMatchObject({ status: "pending" });
      expect(await productMediaState()).toEqual({
        thumbnail: seededThumbnail,
        images: seededImages,
      });

      const result = await deliverSucceededResult(first);
      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));

      const urls = derivativeUrls(first);
      expect(await productMediaState()).toEqual({
        thumbnail: urls.thumbnail,
        images: [urls.image, ...seededImages],
      });
      // The seeded images stay in place with their IDs, so the records that
      // refer to them, such as variant images, stay.
      expect((await productImages()).slice(1)).toEqual(seededWithIds);
      expect(await readUpload(first)).toMatchObject({
        status: "published",
        result_generation: result.generation,
        image_url: urls.image,
        processed_at: expect.any(String),
        processing_error_code: null,
        superseded_by: null,
      });

      // The storefront reads the published product with the new images, and
      // anybody can read the catalog URLs.
      const storeProduct = await api.get(
        `/store/products/${productId}?fields=thumbnail,*images`,
        store.headers()
      );
      expect(storeProduct.data.product.thumbnail).toBe(urls.thumbnail);
      expect(storeProduct.data.product.images[0].url).toBe(urls.image);
      for (const url of [urls.small, urls.image]) {
        const response = await fetch(url);
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer()).equals(WEBP_IMAGE)).toBe(
          true
        );
      }

      // A second pass finds no pending upload and changes nothing.
      const published = await productImages();
      expect(await reconcile()).toEqual(stats({}));
      expect(await productImages()).toEqual(published);
    });

    it("keeps the newer image when the result of the replaced upload arrives late", async () => {
      const older = await upload();
      const newer = await upload(pngImage(), "image/png");
      expect(newer.expected_media_version).toBe(
        older.expected_media_version + 1
      );

      // The result of the replacement arrives first. The older upload has
      // no result yet, but a newer upload has an original, so it can never
      // publish.
      await deliverSucceededResult(newer);
      expect(await reconcile()).toEqual(
        stats({ uploads: 2, superseded: 1, published: 1 })
      );
      const urls = derivativeUrls(newer);
      const expected = {
        thumbnail: urls.thumbnail,
        images: [urls.image, ...seededImages],
      };
      expect(await productMediaState()).toEqual(expected);
      expect(await readUpload(older)).toMatchObject({
        status: "superseded",
        superseded_by: newer.id,
        result_generation: null,
        image_url: null,
      });

      // The older result arrives late. No pass reads it, also after a worker
      // restart, and the newer image stays.
      await deliverSucceededResult(older);
      expect(await reconcile()).toEqual(stats({}));
      expect(await productMediaState()).toEqual(expected);
      expect(await uploadRow(older.id)).toMatchObject({ status: "superseded" });
    });

    it("drops the older result when it arrives before the result of the replacement", async () => {
      const older = await upload();
      const newer = await upload(pngImage(), "image/png");

      await deliverSucceededResult(older);
      expect(await reconcile()).toEqual(
        stats({ uploads: 2, superseded: 1, waiting: 1 })
      );
      // The older derivatives exist, but the product keeps its images.
      expect(await productMediaState()).toEqual({
        thumbnail: seededThumbnail,
        images: seededImages,
      });
      expect(await uploadRow(older.id)).toMatchObject({
        status: "superseded",
        superseded_by: newer.id,
      });

      await deliverSucceededResult(newer);
      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));
      expect(await productMediaState()).toEqual({
        thumbnail: derivativeUrls(newer).thumbnail,
        images: [derivativeUrls(newer).image, ...seededImages],
      });
    });

    it("replaces the image of a published upload with the image of the next upload", async () => {
      const first = await upload();
      await deliverSucceededResult(first);
      await reconcile();
      const kept = (await productImages()).slice(1);
      const second = await upload(pngImage(), "image/png");
      await deliverSucceededResult(second);
      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));

      // The first derivative leaves the images, and the seeded images stay.
      expect(await productMediaState()).toEqual({
        thumbnail: derivativeUrls(second).thumbnail,
        images: [derivativeUrls(second).image, ...seededImages],
      });
      expect((await productImages()).slice(1)).toEqual(kept);
      expect(await uploadRow(first.id)).toMatchObject({ status: "published" });
    });

    it("waits while a newer upload of the product is still uploading", async () => {
      const older = await upload();
      await deliverSucceededResult(older);
      const { result: uploading } = await reserveProductImageUploadWorkflow(
        getContainer()
      ).run({
        input: {
          product_id: productId,
          content_type: "image/png",
          object_bucket: buckets.originals,
          created_by: store.fixtures.merchant.user_id,
        },
      });

      expect(await reconcile()).toEqual(stats({ uploads: 1, deferred: 1 }));
      expect(await uploadRow(older.id)).toMatchObject({ status: "pending" });

      // The newer upload stores no original, so the older one is current.
      await discardProductImageUploadWorkflow(getContainer()).run({
        input: { id: uploading.id },
      });
      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));
      expect((await productMediaState()).thumbnail).toBe(
        derivativeUrls(older).thumbnail
      );
    });

    it("makes a new upload of the product wait until a running publication ends", async () => {
      const current = await upload();
      await deliverSucceededResult(current);
      const service = productMedia();
      const listNewer = service.listNewerProductImageUploads.bind(service);
      let reservation: Promise<{ id: string }> | undefined;
      // A merchant starts a replacement upload after the pass decided that
      // `current` is the current upload and before it publishes.
      const spy = jest
        .spyOn(service, "listNewerProductImageUploads")
        .mockImplementation(async (...args) => {
          const newer = await listNewer(...args);
          reservation = reserveProductImageUploadWorkflow(getContainer())
            .run({
              input: {
                product_id: productId,
                content_type: "image/png",
                object_bucket: buckets.originals,
                created_by: store.fixtures.merchant.user_id,
              },
            })
            .then(({ result }) => result);
          await new Promise((resolve) => setTimeout(resolve, 500));
          return newer;
        });
      try {
        expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));
      } finally {
        spy.mockRestore();
      }
      const replacement = await reservation!;

      // The reservation waited for the media lock of the product, so the
      // publication ran on the uploads that existed when the pass decided.
      const published = await uploadRow(current.id);
      const reserved = await uploadRow(replacement.id);
      expect(published.status).toBe("published");
      expect(reserved.status).toBe("uploading");
      expect(new Date(reserved.created_at).getTime()).toBeGreaterThanOrEqual(
        new Date(published.processed_at).getTime()
      );
    });

    it("completes a publication after a worker restart between the product update and the upload update", async () => {
      const current = await upload();
      await deliverSucceededResult(current);
      const urls = derivativeUrls(current);

      // The worker updated the product and stopped before it marked the
      // upload. A new worker process has only the stored state.
      await updateProductsWorkflow(getContainer()).run({
        input: {
          selector: { id: productId },
          update: {
            thumbnail: urls.thumbnail,
            images: publishedProductImages(
              await productImages(),
              urls.image,
              catalogUrl(productDerivativeKeyPrefix(productId))
            ),
          },
        },
      });
      expect(await uploadRow(current.id)).toMatchObject({ status: "pending" });
      const updated = await productImages();

      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));
      const expected = {
        thumbnail: urls.thumbnail,
        images: [urls.image, ...seededImages],
      };
      expect(await productMediaState()).toEqual(expected);
      // The repeated update keeps every image, also the derivative, with its ID.
      expect(await productImages()).toEqual(updated);
      expect(await uploadRow(current.id)).toMatchObject({ status: "published" });

      // Another pass after a second restart changes nothing.
      expect(await reconcile()).toEqual(stats({}));
      expect(await productMediaState()).toEqual(expected);
    });

    it("restores the product when the upload update fails, and publishes in the next pass", async () => {
      const current = await upload();
      await deliverSucceededResult(current);
      const service = productMedia();
      const spy = jest
        .spyOn(service, "markProductImageUploadPublished")
        .mockRejectedValueOnce(new Error("connection reset"));
      try {
        expect(await reconcile()).toEqual(stats({ uploads: 1, errors: 1 }));
      } finally {
        spy.mockRestore();
      }
      expect(await uploadRow(current.id)).toMatchObject({ status: "pending" });
      expect(await productMediaState()).toEqual({
        thumbnail: seededThumbnail,
        images: seededImages,
      });

      expect(await reconcile()).toEqual(stats({ uploads: 1, published: 1 }));
      expect((await productMediaState()).thumbnail).toBe(
        derivativeUrls(current).thumbnail
      );
    });

    it("records a failed result and leaves the product unchanged", async () => {
      const rejected = await upload(pngImage(), "image/png");
      const reason =
        "DECODED_TOO_LARGE: the image has 4001 x 4000 pixels. The limit is 16000000 pixels.";
      const result = await deliverFailedResult(
        rejected,
        "DECODED_TOO_LARGE",
        reason
      );

      expect(await reconcile()).toEqual(stats({ uploads: 1, failed: 1 }));
      expect(await readUpload(rejected)).toMatchObject({
        status: "failed",
        result_generation: result.generation,
        processing_error_code: "DECODED_TOO_LARGE",
        processing_error: reason,
        image_url: null,
      });
      expect(await productMediaState()).toEqual({
        thumbnail: seededThumbnail,
        images: seededImages,
      });
    });

    it("refuses a result that names another upload", async () => {
      const current = await upload();
      await deliverSucceededResult(current, (result) => {
        result.original.upload_id = "imgup_01M8PCAGMRMYPMJXC09YTAZQP9";
      });

      expect(await reconcile()).toEqual(stats({ uploads: 1, failed: 1 }));
      expect(await uploadRow(current.id)).toMatchObject({
        status: "failed",
        processing_error_code: "INVALID_RESULT",
        processing_error: expect.stringContaining("original.upload_id"),
      });
      expect((await productMediaState()).thumbnail).toBe(seededThumbnail);
    });

    it("refuses a result whose derivative is not the stored object", async () => {
      const current = await upload();
      await deliverSucceededResult(current, (result) => {
        result.derivatives[1].md5_hash = md5(Buffer.from("other bytes"));
      });

      expect(await reconcile()).toEqual(stats({ uploads: 1, failed: 1 }));
      expect(await uploadRow(current.id)).toMatchObject({
        status: "failed",
        processing_error_code: "DERIVATIVE_MISMATCH",
        processing_error: expect.stringContaining("1024.webp has MD5"),
      });
      expect((await productMediaState()).thumbnail).toBe(seededThumbnail);
    });

    it("fails an upload without a result after the result deadline", async () => {
      const current = await upload();
      expect(await reconcile({ resultDeadlineMs: 60_000 })).toEqual(
        stats({ uploads: 1, waiting: 1 })
      );
      expect(await reconcile({ resultDeadlineMs: 0 })).toEqual(
        stats({ uploads: 1, failed: 1 })
      );
      expect(await uploadRow(current.id)).toMatchObject({
        status: "failed",
        processing_error_code: "RESULT_MISSING",
        result_generation: null,
      });
    });

    it("fails an upload whose product was deleted", async () => {
      const created = await api.post(
        "/admin/products",
        { title: `I4 deleted product ${Date.now()}`, options: [{ title: "Default", values: ["Default"] }] },
        store.adminHeaders(merchantToken)
      );
      const product = created.data.product.id as string;
      const current = await upload(JPEG_IMAGE, "image/jpeg", product);
      await api.delete(`/admin/products/${product}`, store.adminHeaders(merchantToken));
      await deliverSucceededResult(current);

      expect(await reconcile()).toEqual(stats({ uploads: 1, failed: 1 }));
      expect(await uploadRow(current.id)).toMatchObject({
        status: "failed",
        processing_error_code: "PRODUCT_NOT_FOUND",
      });
    });
  },
});
