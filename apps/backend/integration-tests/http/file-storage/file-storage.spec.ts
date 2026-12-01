import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { Modules } from "@medusajs/framework/utils";
import type { IFileModuleService } from "@medusajs/framework/types";
import {
  CLOUD_STORAGE_CATALOG_BUCKET_ENV,
  CLOUD_STORAGE_FILES_BUCKET_ENV,
} from "../../../src/utils/cloud-storage";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { pngImage } from "../../utils/product-images";
import {
  createEmulatorBucket,
  EmulatorBucket,
  emulatorBucketName,
  requireLocalStorageEmulator,
} from "../../utils/storage-emulator";

/**
 * The Cloud Storage provider of the File Module (CMPE 48A task I5).
 *
 * The application stores every File Module file on a local Cloud Storage
 * emulator: stock Admin uploads in a catalog bucket, and product imports
 * and exports in a private files bucket. Each run creates its own buckets.
 * The application reads its configuration when the suite loads, so the
 * bucket names are set here.
 *
 * The emulator has no access control, so it cannot refuse an anonymous read
 * of a private object. The suite checks the parts that the application
 * controls: a private file is only in the private bucket, the public URL
 * form does not reach it, and only an authenticated Admin request gets a
 * signed URL from the download route. The deployed check of the bucket permissions belongs to I5's
 * cluster verification.
 */

jest.setTimeout(180_000);

const emulatorHost = requireLocalStorageEmulator();
const catalogBucketName = emulatorBucketName("i5-catalog");
const filesBucketName = emulatorBucketName("i5-files");
process.env[CLOUD_STORAGE_CATALOG_BUCKET_ENV] = catalogBucketName;
process.env[CLOUD_STORAGE_FILES_BUCKET_ENV] = filesBucketName;

const passwords = generateDemoPasswords();
/** The directory of the stock `file-local` provider. */
const staticDir = join(__dirname, "..", "..", "..", "static");

/** Every file under `dir` with its size, sorted by path. */
const listFiles = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[])
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => `${path} ${statSync(path).size}`)
    .sort();

const eventually = async <T>(
  check: () => Promise<T>,
  timeoutMs = 30_000
): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
};

const FILE_ID = "file_[0-9A-HJKMNP-TV-Z]{26}";
const emulatorOrigin = `http://${emulatorHost}`;

/** The documented lifetime of a signed download URL: five minutes. */
const SIGNED_URL_TTL_MS = 5 * 60 * 1000;

/** The time of `X-Goog-Date`, such as `20261201T081339Z`, in milliseconds. */
const signedAt = (signed: URL): number => {
  const date = signed.searchParams.get("X-Goog-Date") ?? "";
  return Date.parse(
    `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T` +
      `${date.slice(9, 11)}:${date.slice(11, 13)}:${date.slice(13, 15)}Z`
  );
};

/** Fakes only `Date`, so the clock reads `now` and then moves on in real time. */
const setClock = (now: number) =>
  jest.useFakeTimers({
    now,
    advanceTimers: true,
    doNotFake: [
      "hrtime",
      "nextTick",
      "performance",
      "queueMicrotask",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "requestIdleCallback",
      "cancelIdleCallback",
      "setImmediate",
      "clearImmediate",
      "setInterval",
      "clearInterval",
      "setTimeout",
      "clearTimeout",
    ],
  });

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer }) => {
    let store: DemoStore;
    let catalog: EmulatorBucket;
    let files: EmulatorBucket;
    let merchantToken: string;
    let buyerToken: string;
    let staticFiles: string[];

    const admin = () => store.adminHeaders(merchantToken);
    const fileModule = () =>
      getContainer().resolve<IFileModuleService>(Modules.FILE);
    const keys = async (bucket: EmulatorBucket) =>
      (await bucket.listObjects()).map(({ key }) => key);

    /** Sends a multipart upload to the stock Admin upload route. */
    const uploadStock = async (
      name: string,
      content: Buffer,
      type: string,
      token: string | null = merchantToken
    ) => {
      const form = new FormData();
      form.append("files", new Blob([new Uint8Array(content)], { type }), name);
      const response = await fetch(new URL("/admin/uploads", api.defaults.baseURL), {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        body: form,
      });
      return { status: response.status, body: await response.json() };
    };

    beforeAll(async () => {
      catalog = await createEmulatorBucket(catalogBucketName);
      files = await createEmulatorBucket(filesBucketName);
      store = await seedDemoStore(api, getContainer(), passwords);
      merchantToken = await store.token("merchant");
      buyerToken = await store.token("buyer_a");
      staticFiles = listFiles(staticDir);
    });

    afterEach(() => {
      // No File Module operation writes to the local disk.
      expect(listFiles(staticDir)).toEqual(staticFiles);
    });

    afterAll(() => {
      delete process.env[CLOUD_STORAGE_CATALOG_BUCKET_ENV];
      delete process.env[CLOUD_STORAGE_FILES_BUCKET_ENV];
    });

    describe("stock Admin uploads", () => {
      it("stores an image in the catalog bucket under the upload prefix and returns its public URL", async () => {
        const image = pngImage();
        const { status, body } = await uploadStock(
          "Front view (1).png",
          image,
          "image/png"
        );

        expect(status).toBe(200);
        const [file] = body.files;
        expect(file.id).toMatch(
          new RegExp(`^stock-uploads/${FILE_ID}/Front-view-1-.png$`)
        );
        expect(file.url).toBe(
          `${emulatorOrigin}/${catalogBucketName}/${file.id}`
        );
        const [stored] = (await catalog.listObjects()).filter(
          ({ key }) => key === file.id
        );
        expect(stored).toMatchObject({ contentType: "image/png", size: image.length });
        expect(await catalog.download(file.id)).toEqual(image);
        const [metadata] = await catalog.bucket.storage
          .bucket(catalogBucketName)
          .file(file.id)
          .getMetadata();
        expect(metadata.cacheControl).toBe("public, max-age=3600");
        expect(await keys(files)).toEqual([]);

        // An anonymous browser loads the image from its URL.
        const anonymous = await fetch(file.url);
        expect(anonymous.status).toBe(200);
        expect(Buffer.from(await anonymous.arrayBuffer())).toEqual(image);

        // GET /admin/uploads/:id returns the same public URL.
        const retrieved = await api.get(
          `/admin/uploads/${encodeURIComponent(file.id)}`,
          admin()
        );
        expect(retrieved.data.file).toEqual({ id: file.id, url: file.url });
      });

      it("gives two uploads with the same name different objects", async () => {
        const first = await uploadStock("same.png", pngImage(), "image/png");
        const second = await uploadStock("same.png", pngImage(), "image/png");
        expect(first.body.files[0].id).not.toBe(second.body.files[0].id);
        expect(await keys(catalog)).toEqual(
          expect.arrayContaining([first.body.files[0].id, second.body.files[0].id])
        );
      });

      it("creates a product with an uploaded image, as the Admin create and media dialogs do", async () => {
        const { body } = await uploadStock("product.png", pngImage(), "image/png");
        const url = body.files[0].url;

        const created = await api.post(
          "/admin/products",
          {
            title: "I5 upload product",
            options: [{ title: "Default", values: ["Default"] }],
            variants: [
              { title: "Default", options: { Default: "Default" }, prices: [] },
            ],
            images: [{ url }],
            thumbnail: url,
          },
          admin()
        );
        expect(created.status).toBe(200);
        expect(created.data.product.thumbnail).toBe(url);
        expect(created.data.product.images.map((image) => image.url)).toEqual([url]);

        // The media dialog adds a second upload to the same product.
        const more = await uploadStock("side.png", pngImage(), "image/png");
        const updated = await api.post(
          `/admin/products/${created.data.product.id}`,
          { images: [{ url }, { url: more.body.files[0].url }] },
          admin()
        );
        expect(updated.data.product.images.map((image) => image.url)).toEqual([
          url,
          more.body.files[0].url,
        ]);
      });

      it("refuses an upload without Admin credentials and with a buyer token", async () => {
        const before = await keys(catalog);
        expect((await uploadStock("a.png", pngImage(), "image/png", null)).status).toBe(401);
        expect((await uploadStock("a.png", pngImage(), "image/png", buyerToken)).status).toBe(401);
        expect(await keys(catalog)).toEqual(before);
      });

      it("deletes an uploaded file, and a second delete succeeds", async () => {
        const { body } = await uploadStock("gone.png", pngImage(), "image/png");
        const path = `/admin/uploads/${encodeURIComponent(body.files[0].id)}`;

        expect((await api.delete(path, admin())).data).toEqual({
          id: body.files[0].id,
          object: "file",
          deleted: true,
        });
        expect(await keys(catalog)).not.toContain(body.files[0].id);
        expect((await api.delete(path, admin())).status).toBe(200);
        expect((await fetch(body.files[0].url)).status).toBe(404);
      });

      it("refuses to read or delete a catalog object that the File Module did not write", async () => {
        const derivative = "products/prod_1/uploads/imgup_1/1/320.webp";
        await catalog.bucket.createObject(
          derivative,
          (await import("node:stream")).Readable.from([Buffer.from("webp")]),
          { contentType: "image/webp" }
        );

        for (const id of [derivative, "stock-uploads/../products/prod_1/uploads/imgup_1/1/320.webp"]) {
          const path = `/admin/uploads/${encodeURIComponent(id)}`;
          const removed = await api.delete(path, {
            ...admin(),
            validateStatus: () => true,
          });
          expect(removed.status).toBe(404);
          const read = await api.get(path, { ...admin(), validateStatus: () => true });
          expect(read.status).toBe(404);
        }
        expect(await keys(catalog)).toContain(derivative);
      });
    });

    describe("product export and import", () => {
      const exportProducts = async () => {
        const before = new Set(await keys(files));
        const started = await api.post("/admin/products/export", {}, admin());
        expect(started.status).toBe(202);
        const key = await eventually(async () => {
          const [created] = (await keys(files)).filter((k) => !before.has(k));
          expect(created).toMatch(
            new RegExp(`^private-files/${FILE_ID}/\\d+-product-exports.csv$`)
          );
          return created;
        });
        const notification = await eventually(async () => {
          const { data } = await api.get(
            "/admin/notifications?fields=data&order=-created_at",
            admin()
          );
          const found = data.notifications.find(
            (n) => n.data?.file?.filename && key.endsWith(n.data.file.filename)
          );
          expect(found).toBeDefined();
          return found;
        });
        return { key, url: notification.data.file.url as string };
      };

      /** Requests `path` without following a redirect. */
      const download = (path: string, headers: object = admin()) =>
        api.get(path, { ...headers, maxRedirects: 0, validateStatus: () => true });

      /** Follows the download route of `path` to the signed URL of the file. */
      const signedDownload = async (path: string) => {
        const response = await download(path);
        expect(response.status).toBe(302);
        expect(response.headers["cache-control"]).toBe("private, no-store");
        return new URL(response.headers.location);
      };

      it("writes the export to the private files bucket and links it through the Admin download route", async () => {
        const { key, url } = await exportProducts();

        expect(await keys(catalog)).not.toContain(key);
        // The export is a resumable upload. fake-gcs-server 1.56.1 replaces
        // the type of the initiation request with the type of the last data
        // request, unlike Cloud Storage, so only the cache policy is checked.
        const [metadata] = await files.bucket.storage
          .bucket(filesBucketName)
          .file(key)
          .getMetadata();
        expect(metadata.cacheControl).toBe("private, no-store");
        const csv = (await files.download(key)).toString("utf8");
        expect(csv.split("\n")[0]).toContain("Product Id");

        // The notification keeps a stable link, not a signed URL.
        expect(url).toBe(`/admin/file-downloads?key=${encodeURIComponent(key)}`);

        const signed = await signedDownload(url);
        expect(`${signed.origin}${signed.pathname}`).toBe(
          `${emulatorOrigin}/${filesBucketName}/${key
            .split("/")
            .map(encodeURIComponent)
            .join("/")}`
        );
        expect(signed.searchParams.get("X-Goog-Algorithm")).toBe("GOOG4-RSA-SHA256");
        expect(signed.searchParams.get("X-Goog-Expires")).toBe(
          String(SIGNED_URL_TTL_MS / 1000)
        );
        expect(signed.searchParams.get("X-Goog-Signature")).toBeTruthy();
        expect(signed.searchParams.get("response-content-disposition")).toBe(
          `attachment; filename="${key.split("/").pop()}"`
        );
        expect(await (await fetch(signed)).text()).toBe(csv);

        // The public URL form of the catalog does not reach the export.
        const publicForm = await fetch(`${emulatorOrigin}/${catalogBucketName}/${key}`);
        expect(publicForm.status).toBe(404);

        // Only an Admin gets a URL of the export.
        const path = `/admin/uploads/${encodeURIComponent(key)}`;
        expect((await api.get(path, { validateStatus: () => true })).status).toBe(401);
        expect(
          (
            await api.get(path, {
              ...store.adminHeaders(buyerToken),
              validateStatus: () => true,
            })
          ).status
        ).toBe(401);
        const retrieved = await api.get(path, admin());
        expect(retrieved.data.file).toEqual({ id: key, url });
      });

      it("keeps the export link working after a signed URL expires", async () => {
        const { key, url } = await exportProducts();
        const csv = (await files.download(key)).toString("utf8");

        const first = await signedDownload(url);
        const firstExpiry = signedAt(first) + SIGNED_URL_TTL_MS;

        // A merchant opens the notification after the first URL expired.
        setClock(firstExpiry + 60_000);
        try {
          const later = await signedDownload(url);
          expect(signedAt(later)).toBeGreaterThan(firstExpiry);
          expect(later.searchParams.get("X-Goog-Expires")).toBe(
            String(SIGNED_URL_TTL_MS / 1000)
          );
          expect(await (await fetch(later)).text()).toBe(csv);
        } finally {
          jest.useRealTimers();
        }
      });

      it("refuses the download route without Admin credentials and for keys outside the private prefix", async () => {
        const { key, url } = await exportProducts();

        expect((await download(url, {})).status).toBe(401);
        expect((await download(url, store.adminHeaders(buyerToken))).status).toBe(401);

        const stock = (await uploadStock("public.png", pngImage(), "image/png")).body
          .files[0].id;
        const missing = key.replace(/file_[0-9A-Z]+/, "file_01J00000000000000000000000");
        for (const other of [
          stock,
          `private-files/../${stock}`,
          "products/prod_1/uploads/imgup_1/1/320.webp",
          missing,
        ]) {
          const refused = await download(
            `/admin/file-downloads?key=${encodeURIComponent(other)}`
          );
          expect(refused.status).toBe(404);
          expect(refused.headers.location).toBeUndefined();
        }
        expect((await download("/admin/file-downloads")).status).toBe(400);
      });

      it("reads a private file through the File Module as a buffer and as a stream", async () => {
        const { key } = await exportProducts();
        const csv = (await files.download(key)).toString("utf8");

        expect((await fileModule().getAsBuffer(key)).toString("utf8")).toBe(csv);
        expect(await text(await fileModule().getDownloadStream(key))).toBe(csv);

        const missing = key.replace(/file_[0-9A-Z]+/, "file_01J00000000000000000000000");
        await expect(fileModule().getAsBuffer(missing)).rejects.toMatchObject({
          type: "not_found",
        });
        await expect(fileModule().getDownloadStream(missing)).rejects.toMatchObject({
          type: "not_found",
        });
        await expect(fileModule().retrieveFile(missing)).rejects.toMatchObject({
          type: "not_found",
        });
      });

      it("imports a CSV that the Admin uploads to a signed URL into the private files bucket", async () => {
        const { key: exportKey } = await exportProducts();
        const csv = await files.download(exportKey);

        // The steps of the Admin import dialog (js-sdk product.createImport).
        const presigned = await api.post(
          "/admin/uploads/presigned-urls",
          { originalname: "products.csv", mime_type: "text/csv", size: csv.length },
          admin()
        );
        expect(presigned.status).toBe(200);
        const { url, filename } = presigned.data;
        expect(filename).toMatch(new RegExp(`^private-files/${FILE_ID}/[0-9A-Z]{26}.csv$`));
        expect(new URL(url).origin).toBe(emulatorOrigin);
        expect(new URL(url).pathname.startsWith(`/${filesBucketName}/`)).toBe(true);

        const put = await fetch(url, {
          method: "PUT",
          headers: { "content-type": "text/csv" },
          body: new Uint8Array(csv),
        });
        expect(put.status).toBe(200);
        expect(await files.download(filename)).toEqual(csv);

        const before = new Set(await keys(files));
        const imported = await api.post(
          "/admin/products/imports",
          {
            file_key: filename,
            originalname: presigned.data.originalname,
            extension: presigned.data.extension,
            size: presigned.data.size,
            mime_type: presigned.data.mime_type,
          },
          admin()
        );
        expect(imported.status).toBe(202);
        expect(imported.data.summary.toUpdate).toBeGreaterThan(0);
        expect(imported.data.summary.toCreate).toBe(0);

        // The import chunks are private files too.
        const chunks = (await keys(files)).filter((k) => !before.has(k));
        expect(chunks.length).toBeGreaterThan(0);
        for (const chunk of chunks) {
          expect(chunk).toMatch(new RegExp(`^private-files/${FILE_ID}/[0-9A-Z]{26}.csv-\\d+.json$`));
        }
        expect(await keys(catalog)).toEqual(
          expect.not.arrayContaining([expect.stringMatching(/^private-files\//)])
        );

        await api.post(
          `/admin/products/imports/${imported.data.transaction_id}/confirm`,
          {},
          admin()
        );
        // The import deletes its chunks after it applies them.
        await eventually(async () => {
          const left = (await keys(files)).filter((k) => chunks.includes(k));
          expect(left).toEqual([]);
        });
      });
    });
  },
});
