import { createHash } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { Readable } from "node:stream";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import {
  PRODUCT_IMAGE_MAX_BYTES,
  PRODUCT_MEDIA_MODULE,
  originalObjectKey,
  type ProductMediaModuleService,
} from "../../../src/modules/product-media";
import {
  CLOUD_STORAGE_ORIGINALS_BUCKET_ENV,
  CloudStorageBucket,
  createCloudStorageClient,
} from "../../../src/utils/cloud-storage";
import {
  reconcileProductImageUploads,
  reserveProductImageUploadWorkflow,
  type ProductImageUploadReconciliationOptions,
} from "../../../src/workflows/product-media";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import {
  GIF_IMAGE,
  JPEG_IMAGE,
  jpegImage,
  pngImage,
} from "../../utils/product-images";
import {
  createEmulatorBucket,
  EmulatorBucket,
  emulatorBucketName,
  requireLocalStorageEmulator,
} from "../../utils/storage-emulator";

/**
 * Merchant product image uploads (CMPE 48A task I1).
 *
 * The API writes each original to a private bucket on a local Cloud Storage
 * emulator. Each run creates its own bucket. The application reads its
 * configuration when the suite loads, so the bucket name is set here.
 */

jest.setTimeout(180_000);

requireLocalStorageEmulator();
const bucketName = emulatorBucketName("i1-originals");
process.env[CLOUD_STORAGE_ORIGINALS_BUCKET_ENV] = bucketName;

const passwords = generateDemoPasswords();
const backendDir = join(__dirname, "..", "..", "..");
/** The directory of the stock `file-local` provider. */
const staticDir = join(backendDir, "static");

/** The type that a client derives from a file name, as browsers do. */
const typeFromExtension = (filename: string) =>
  ({ jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png" }[
    filename.split(".").pop()!.toLowerCase()
  ] ?? "application/octet-stream");

/** Every file under `dir` with its size, sorted by path. */
const listFiles = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => `${path} ${statSync(path).size}`)
    .sort();

const eventually = async <T>(
  check: () => Promise<T>,
  timeoutMs = 20_000
): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
};

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let originals: EmulatorBucket;
    let merchantToken: string;
    let buyerToken: string;
    let productId: string;
    let otherProductId: string;
    /** The seeded catalog: every product with its thumbnail and images. */
    let seededCatalog: unknown;

    const catalog = async () => {
      const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
      const { data } = await query.graph({
        entity: "product",
        fields: ["id", "handle", "thumbnail", "images.url", "images.rank"],
      });
      return data
        .map((product) => ({
          id: product.id,
          handle: product.handle,
          thumbnail: product.thumbnail,
          images: (product.images ?? [])
            .map((image) => `${image!.rank} ${image!.url}`)
            .sort(),
        }))
        .sort((a, b) => a.id.localeCompare(b.id));
    };

    const productMedia = () =>
      getContainer().resolve<ProductMediaModuleService>(PRODUCT_MEDIA_MODULE);

    /** Runs one worker pass that settles the upload rows. */
    const reconcile = (options?: ProductImageUploadReconciliationOptions) =>
      reconcileProductImageUploads(getContainer(), options);

    const uploadRows = async () =>
      (
        await dbConnection.raw(
          `SELECT * FROM "product_image_upload" ORDER BY "created_at", "id"`
        )
      ).rows;

    const upload = (
      product: string,
      body: Buffer | Readable,
      options: { token?: string; contentType?: string } = {}
    ) =>
      api.post(`/admin/products/${product}/image-uploads`, body, {
        headers: {
          ...(options.token
            ? { authorization: `Bearer ${options.token}` }
            : {}),
          ...(options.contentType
            ? { "content-type": options.contentType }
            : {}),
        },
        maxBodyLength: Infinity,
        validateStatus: () => true,
      });

    /**
     * Sends the headers and `chunks` without ending the body, and resolves
     * with the response. The caller ends or destroys `request`.
     */
    const openUpload = (
      product: string,
      headers: Record<string, string>,
      chunks: Buffer[]
    ) => {
      const request = httpRequest(
        new URL(
          `/admin/products/${product}/image-uploads`,
          api.defaults.baseURL
        ),
        { method: "POST", headers }
      );
      request.on("error", () => undefined);
      const response = new Promise<{ status: number; body: any }>(
        (resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("No response within 10 s")),
            10_000
          );
          request.on("close", () => clearTimeout(timer));
          request.on("response", (incoming) => {
            let body = "";
            incoming.setEncoding("utf8");
            incoming.on("data", (chunk) => (body += chunk));
            incoming.on("end", () => {
              clearTimeout(timer);
              resolve({ status: incoming.statusCode!, body: JSON.parse(body) });
            });
          });
        }
      );
      // A caller that destroys the request does not read the response.
      response.catch(() => undefined);
      chunks.forEach((chunk) => request.write(chunk));
      return { request, response };
    };

    /** Runs `act` and checks that it left no object, no row and no file. */
    const expectNoUploadTrace = async (act: () => Promise<void>) => {
      const objects = await originals.listObjects();
      const files = listFiles(staticDir);
      await act();
      expect(await uploadRows()).toEqual([]);
      expect(await originals.listObjects()).toEqual(objects);
      expect(listFiles(staticDir)).toEqual(files);
      expect(await catalog()).toEqual(seededCatalog);
    };

    beforeAll(async () => {
      originals = await createEmulatorBucket(bucketName);
      store = await seedDemoStore(api, getContainer(), passwords);
      merchantToken = await store.token("merchant");
      buyerToken = await store.token("buyer_a");
      seededCatalog = await catalog();
      const products = seededCatalog as { id: string }[];
      productId = store.fixtures.storefront.product_id;
      otherProductId = products.find(({ id }) => id !== productId)!.id;
    });

    afterAll(() => {
      delete process.env[CLOUD_STORAGE_ORIGINALS_BUCKET_ENV];
    });

    describe("POST /admin/products/:id/image-uploads", () => {
      it("stores a merchant JPEG as a pending upload and leaves the catalog unchanged", async () => {
        const filesBefore = listFiles(staticDir);
        const objectsBefore = await originals.listObjects();

        const response = await upload(productId, JPEG_IMAGE, {
          token: merchantToken,
          contentType: typeFromExtension("synthetic-photo.jpg"),
        });

        expect(response.status).toBe(201);
        const created = response.data.product_image_upload;
        expect(created).toEqual({
          id: expect.stringMatching(/^imgup_[0-9A-Z]{26}$/),
          product_id: productId,
          expected_media_version: 1,
          status: "pending",
          content_type: "image/jpeg",
          size: JPEG_IMAGE.length,
          object_bucket: bucketName,
          object_key: originalObjectKey({
            product_id: productId,
            upload_id: created.id,
            content_type: "image/jpeg",
          }),
          object_generation: expect.stringMatching(/^[1-9][0-9]*$/),
          created_by: store.fixtures.merchant.user_id,
          stored_at: expect.any(String),
          failed_at: null,
          failure: null,
          // The worker sets these fields when it reads the result (I4).
          processed_at: null,
          result_generation: null,
          processing_error_code: null,
          processing_error: null,
          superseded_by: null,
          thumbnail_url: null,
          image_url: null,
          created_at: expect.any(String),
          updated_at: expect.any(String),
        });

        // The original is in the private bucket with the recorded generation.
        const objects = await originals.listObjects();
        expect(objects).toEqual(expect.arrayContaining(objectsBefore));
        expect(
          objects.filter(
            ({ key }) => !objectsBefore.some((before) => before.key === key)
          )
        ).toEqual([
          {
            bucket: bucketName,
            key: created.object_key,
            generation: created.object_generation,
            size: JPEG_IMAGE.length,
            contentType: "image/jpeg",
            md5Hash: createHash("md5").update(JPEG_IMAGE).digest("base64"),
            metadata: {
              upload_id: created.id,
              product_id: productId,
              expected_media_version: "1",
            },
          },
        ]);
        expect(
          (await originals.download(created.object_key)).equals(JPEG_IMAGE)
        ).toBe(true);

        // One pending row with the same values.
        const [row, ...others] = await uploadRows();
        expect(others).toEqual([]);
        expect(row).toEqual(
          expect.objectContaining({
            id: created.id,
            product_id: productId,
            expected_media_version: 1,
            status: "pending",
            object_bucket: bucketName,
            object_key: created.object_key,
            object_generation: created.object_generation,
            size: JPEG_IMAGE.length,
            failed_at: null,
            failure: null,
            deleted_at: null,
          })
        );

        const read = await api.get(
          `/admin/products/${productId}/image-uploads/${created.id}`,
          { headers: { authorization: `Bearer ${merchantToken}` } }
        );
        expect(read.data.product_image_upload).toEqual(created);

        // The stock file provider wrote nothing, and the product keeps its
        // seeded images until the worker publishes a result (I4).
        expect(listFiles(staticDir)).toEqual(filesBefore);
        expect(await catalog()).toEqual(seededCatalog);
      });

      it("gives every upload of a product the next media version, also when two run at once", async () => {
        const send = (product: string, body: Buffer, contentType: string) =>
          upload(product, body, { token: merchantToken, contentType });

        const concurrent = await Promise.all([
          send(productId, JPEG_IMAGE, "image/jpeg"),
          send(productId, pngImage(), "image/png"),
        ]);
        expect(concurrent.map(({ status }) => status)).toEqual([201, 201]);
        const third = await send(productId, pngImage(), "image/png");
        const other = await send(otherProductId, JPEG_IMAGE, "image/jpeg");
        expect([third.status, other.status]).toEqual([201, 201]);

        const uploads = [...concurrent, third, other].map(
          ({ data }) => data.product_image_upload
        );
        expect(
          uploads
            .slice(0, 2)
            .map(({ expected_media_version }) => expected_media_version)
            .sort()
        ).toEqual([1, 2]);
        expect(uploads[2]).toMatchObject({
          product_id: productId,
          expected_media_version: 3,
          content_type: "image/png",
        });
        expect(uploads[2].object_key).toMatch(/\.png$/);
        expect(uploads[3]).toMatchObject({
          product_id: otherProductId,
          expected_media_version: 1,
        });

        const keys = uploads.map(({ object_key }) => object_key);
        expect(new Set(keys).size).toBe(4);
        const stored = (await originals.listObjects()).filter(({ key }) =>
          keys.includes(key)
        );
        expect(stored).toHaveLength(4);
        expect(await catalog()).toEqual(seededCatalog);
      });

      it("accepts an image of exactly 5 MiB", async () => {
        const image = jpegImage(PRODUCT_IMAGE_MAX_BYTES);
        const response = await upload(productId, image, {
          token: merchantToken,
          contentType: "image/jpeg",
        });
        expect(response.status).toBe(201);
        const created = response.data.product_image_upload;
        expect(created.size).toBe(PRODUCT_IMAGE_MAX_BYTES);
        expect(
          (await originals.download(created.object_key)).equals(image)
        ).toBe(true);
      });

      it("rejects a request without a session or token", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, JPEG_IMAGE, {
            contentType: "image/jpeg",
          });
          expect(response.status).toBe(401);
        });
      });

      it("rejects a buyer", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, JPEG_IMAGE, {
            token: buyerToken,
            contentType: "image/jpeg",
          });
          expect(response.status).toBe(401);
        });
      });

      it("rejects an upload to a missing product", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(
            "prod_01KB0000000000000000000000",
            JPEG_IMAGE,
            { token: merchantToken, contentType: "image/jpeg" }
          );
          expect(response.status).toBe(404);
        });
      });

      it("rejects a GIF disguised by a .jpg extension", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, GIF_IMAGE, {
            token: merchantToken,
            contentType: typeFromExtension("disguised.jpg"),
          });
          expect(response.status).toBe(415);
          expect(response.data).toEqual({
            type: "invalid_data",
            code: "signature_mismatch",
            message: "The file is not image/jpeg or image/png",
          });
        });
      });

      it("rejects a PNG declared as JPEG", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, pngImage(), {
            token: merchantToken,
            contentType: typeFromExtension("renamed.jpg"),
          });
          expect(response.status).toBe(415);
          expect(response.data.message).toBe(
            "The file is image/png, but Content-Type is image/jpeg"
          );
        });
      });

      it("rejects an unsupported Content-Type", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, JPEG_IMAGE, {
            token: merchantToken,
            contentType: "text/plain",
          });
          expect(response.status).toBe(415);
          expect(response.data.code).toBe("unsupported_media_type");
        });
      });

      it("rejects an empty body", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(productId, Buffer.alloc(0), {
            token: merchantToken,
            contentType: "image/png",
          });
          expect(response.status).toBe(400);
          expect(response.data.code).toBe("empty_file");
        });
      });

      it("rejects 5 MiB plus one byte from Content-Length before it reads the body", async () => {
        await expectNoUploadTrace(async () => {
          // The client announces the size and sends only the first bytes.
          // The API answers without waiting for the rest of the body.
          const { request, response } = openUpload(
            productId,
            {
              authorization: `Bearer ${merchantToken}`,
              "content-type": "image/png",
              "content-length": String(PRODUCT_IMAGE_MAX_BYTES + 1),
            },
            [pngImage()]
          );
          try {
            const { status, body } = await response;
            expect(status).toBe(413);
            expect(body.code).toBe("file_too_large");
          } finally {
            request.destroy();
          }
        });
      });

      it("reads a complete body after it rejects 5 MiB plus one byte, so the client gets the response", async () => {
        await expectNoUploadTrace(async () => {
          const response = await upload(
            productId,
            pngImage({ size: PRODUCT_IMAGE_MAX_BYTES + 1 }),
            { token: merchantToken, contentType: "image/png" }
          );
          expect(response.status).toBe(413);
          expect(response.data.code).toBe("file_too_large");
        });
      });

      it("rejects 5 MiB plus one byte while it streams a body without Content-Length", async () => {
        const image = pngImage({ size: PRODUCT_IMAGE_MAX_BYTES + 1 });
        await expectNoUploadTrace(async () => {
          // A stream body has no Content-Length, so the body is chunked and
          // the API reserves the upload before it counts past the cap.
          const chunks = Readable.from(
            Array.from({ length: Math.ceil(image.length / 65_536) }, (_, i) =>
              image.subarray(i * 65_536, (i + 1) * 65_536)
            )
          );
          const response = await upload(productId, chunks, {
            token: merchantToken,
            contentType: "image/png",
          });
          expect(response.request.getHeader("content-length")).toBeUndefined();
          expect(response.status).toBe(413);
          expect(response.data.code).toBe("file_too_large");
        });
      });

      it("discards the reserved upload when the client stops sending", async () => {
        await expectNoUploadTrace(async () => {
          const { request } = openUpload(
            productId,
            {
              authorization: `Bearer ${merchantToken}`,
              "content-type": "image/jpeg",
              "transfer-encoding": "chunked",
            },
            [JPEG_IMAGE]
          );
          // The API reserves the upload once the signature matches.
          await eventually(async () => {
            expect(await uploadRows()).toHaveLength(1);
          });
          request.destroy();
          await eventually(async () => {
            expect(await uploadRows()).toEqual([]);
          });
        });
      });

      it("keeps an upload whose write timed out, and the worker stores the original of a late commit", async () => {
        const write = jest
          .spyOn(productMedia().originals!, "createObject")
          .mockRejectedValueOnce(new Error("network timeout"));
        const objectsBefore = await originals.listObjects();
        const filesBefore = listFiles(staticDir);
        const response = await upload(productId, JPEG_IMAGE, {
          token: merchantToken,
          contentType: "image/jpeg",
        });
        write.mockRestore();
        expect(response.status).toBe(500);

        // The row stays with the failure, because the write can still land.
        const [kept, ...others] = await uploadRows();
        expect(others).toEqual([]);
        expect(kept).toEqual(
          expect.objectContaining({
            status: "uploading",
            failed_at: expect.any(Date),
            failure: "network timeout",
            object_generation: null,
          })
        );
        expect(await originals.listObjects()).toEqual(objectsBefore);

        // Cloud Storage commits the write after the client gave up.
        const late = await originals.bucket.createObject(
          kept.object_key,
          Readable.from([JPEG_IMAGE]),
          { contentType: "image/jpeg" }
        );

        // Within the settle delay the worker leaves the row.
        expect(await reconcile()).toEqual({
          uploads: 0,
          stored: 0,
          discarded: 0,
          failed: 0,
        });
        expect(await uploadRows()).toEqual([kept]);

        expect(await reconcile({ settleAfterMs: 0 })).toEqual({
          uploads: 1,
          stored: 1,
          discarded: 0,
          failed: 0,
        });
        expect(await uploadRows()).toEqual([
          expect.objectContaining({
            id: kept.id,
            status: "pending",
            object_generation: late.generation,
            size: JPEG_IMAGE.length,
            stored_at: expect.any(Date),
            failure: "network timeout",
          }),
        ]);
        expect(listFiles(staticDir)).toEqual(filesBefore);
        expect(await catalog()).toEqual(seededCatalog);
      });

      it("keeps an upload whose write failed, and the worker deletes it when no original appeared", async () => {
        const write = jest
          .spyOn(productMedia().originals!, "createObject")
          .mockRejectedValueOnce(new Error("socket hang up"));
        try {
          await expectNoUploadTrace(async () => {
            const response = await upload(productId, JPEG_IMAGE, {
              token: merchantToken,
              contentType: "image/jpeg",
            });
            expect(response.status).toBe(500);
            expect(await uploadRows()).toEqual([
              expect.objectContaining({
                status: "uploading",
                failed_at: expect.any(Date),
                failure: "socket hang up",
              }),
            ]);
            expect((await reconcile()).uploads).toBe(0);
            expect(await reconcile({ settleAfterMs: 0 })).toEqual({
              uploads: 1,
              stored: 0,
              discarded: 1,
              failed: 0,
            });
          });
        } finally {
          write.mockRestore();
        }
      });

      it("answers promptly and keeps the upload for the worker when Cloud Storage is unreachable", async () => {
        // A loopback port that refuses connections, because nothing listens.
        const server = createNetServer();
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve)
        );
        const { port } = server.address() as AddressInfo;
        await new Promise((resolve) => server.close(resolve));
        const unreachable = new CloudStorageBucket(
          createCloudStorageClient({ emulatorHost: `127.0.0.1:${port}` }),
          originals.name
        );
        const write = jest
          .spyOn(productMedia().originals!, "createObject")
          .mockImplementationOnce((key, source, options) =>
            unreachable.createObject(key, source, options)
          );
        try {
          await expectNoUploadTrace(async () => {
            const startedAt = Date.now();
            const response = await upload(productId, JPEG_IMAGE, {
              token: merchantToken,
              contentType: "image/jpeg",
            });
            expect(response.status).toBe(500);
            expect(Date.now() - startedAt).toBeLessThan(10_000);
            expect(await uploadRows()).toEqual([
              expect.objectContaining({
                status: "uploading",
                failed_at: expect.any(Date),
                failure: expect.stringContaining("ECONNREFUSED"),
                object_generation: null,
              }),
            ]);
            expect((await reconcile()).uploads).toBe(0);
            expect(await reconcile({ settleAfterMs: 0 })).toEqual({
              uploads: 1,
              stored: 0,
              discarded: 1,
              failed: 0,
            });
          });
        } finally {
          write.mockRestore();
        }
      });

      it("keeps an upload whose completion failed, and the worker stores it", async () => {
        const complete = jest
          .spyOn(productMedia(), "markProductImageUploadStored")
          .mockRejectedValueOnce(new Error("database unavailable"));
        const response = await upload(productId, JPEG_IMAGE, {
          token: merchantToken,
          contentType: "image/jpeg",
        });
        complete.mockRestore();
        expect(response.status).toBe(500);

        const [kept] = await uploadRows();
        expect(kept).toEqual(
          expect.objectContaining({
            status: "uploading",
            failure: "database unavailable",
          })
        );
        const original = (await originals.listObjects()).find(
          ({ key }) => key === kept.object_key
        )!;
        expect(original.size).toBe(JPEG_IMAGE.length);

        expect((await reconcile()).uploads).toBe(0);
        expect(await reconcile({ settleAfterMs: 0 })).toEqual({
          uploads: 1,
          stored: 1,
          discarded: 0,
          failed: 0,
        });
        expect(await uploadRows()).toEqual([
          expect.objectContaining({
            id: kept.id,
            status: "pending",
            object_generation: original.generation,
          }),
        ]);
      });

      it("settles uploads that a stopped request left uploading, after the abandon delay", async () => {
        // Two requests reserved an upload and stopped before they ended it,
        // for example in an API process that stopped. One original was
        // stored before the stop.
        const reserve = () =>
          reserveProductImageUploadWorkflow(getContainer()).run({
            input: {
              product_id: productId,
              content_type: "image/jpeg",
              object_bucket: bucketName,
              created_by: store.fixtures.merchant.user_id,
            },
          });
        const { result: withOriginal } = await reserve();
        const { result: withoutOriginal } = await reserve();
        const stored = await originals.bucket.createObject(
          withOriginal.object_key,
          Readable.from([JPEG_IMAGE]),
          { contentType: "image/jpeg" }
        );

        // A request can still run within the abandon delay.
        expect((await reconcile({ settleAfterMs: 0 })).uploads).toBe(0);
        expect(await reconcile({ abandonAfterMs: 0 })).toEqual({
          uploads: 2,
          stored: 1,
          discarded: 1,
          failed: 0,
        });
        expect(await uploadRows()).toEqual([
          expect.objectContaining({
            id: withOriginal.id,
            status: "pending",
            object_generation: stored.generation,
            failed_at: null,
          }),
        ]);
        expect(
          (await originals.listObjects()).some(
            ({ key }) => key === withoutOriginal.object_key
          )
        ).toBe(false);
      });
    });

    describe("GET /admin/products/:id/image-uploads/:upload_id", () => {
      it("finds an upload only under its own product", async () => {
        const created = (
          await upload(productId, JPEG_IMAGE, {
            token: merchantToken,
            contentType: "image/jpeg",
          })
        ).data.product_image_upload;
        const headers = { authorization: `Bearer ${merchantToken}` };
        const own = await api.get(
          `/admin/products/${productId}/image-uploads/${created.id}`,
          { headers }
        );
        expect(own.status).toBe(200);
        const other = await api.get(
          `/admin/products/${otherProductId}/image-uploads/${created.id}`,
          { headers, validateStatus: () => true }
        );
        expect(other.status).toBe(404);
        const buyer = await api.get(
          `/admin/products/${productId}/image-uploads/${created.id}`,
          {
            headers: { authorization: `Bearer ${buyerToken}` },
            validateStatus: () => true,
          }
        );
        expect(buyer.status).toBe(401);
      });
    });
  },
});
