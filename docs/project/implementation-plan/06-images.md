# 06 · Originals, resized catalog images and processing results

**Assignment.** Backend traces merchant upload and catalog publication. Infrastructure specifies storage, identity and trigger placement. Use A2–A3 and architecture §2.1. The seed already points at external product images. Demonstrate the new pipeline with a newly uploaded image while preserving existing product URLs. [Seed](../../../apps/backend/src/migration-scripts/initial-data-seed.ts) · [Frontend image configuration](../../../apps/storefront/next.config.js)

| Location | Write | Read | Trigger or consumer |
| --- | --- | --- | --- |
| Private originals | Authenticated merchant via API-authorized upload | Image function | Object-finalized Eventarc trigger on this bucket only |
| Catalog derivatives | Image function | Catalog browsers | Worker publishes the catalog URL through Medusa |
| Stock Admin uploads (I5) | API through the selected file provider, under an upload prefix in the catalog bucket | Catalog browsers and Admin | None. The prefix is outside the originals trigger. |
| Private File Module objects (I5) | API through the selected file provider | Authorized API | Product import and export files |
| Private processing results | Image function | Worker | Worker reconciles result with the current product/upload |
| Private quote documents | PDF function | Authorized API | Quote download. Separate permissions and retention. |

**Observed in source, 19 November 2026.** In `@medusajs/dashboard@2.22.7/dist`, both `product-create-*.mjs` and `product-media-*.mjs` call `sdk.admin.upload.create` before attaching the returned URLs. The edit dialog submits `images` and `thumbnail` separately to the product mutation. In `@medusajs/medusa/dist/api/admin/uploads/route.js`, the handler passes file buffers to `uploadFilesWorkflow` with public access. The upload alone carries no product ID. The storefront uses unoptimized images. Its configured hosts include upstream S3 assets. [App image config](../../../apps/storefront/next.config.js) · [Seed catalog](../../../apps/backend/src/migration-scripts/initial-data-seed.ts)

**Decision for I1.** Add a merchant action on an existing product. Create the product first when adding new media. The authenticated action records product ID, upload ID and expected media version, then streams one bounded original into private storage. Keep the existing public catalog URL until the worker commits a successful result. A generic replacement of the upload provider would still attach a URL before processing finishes. Demonstrate the new action explicitly and preserve the existing seeded catalog.

**Admin upload trace, observed in source on 30 November 2026.**
The installed packages are `@medusajs/dashboard`, `@medusajs/js-sdk`, `@medusajs/medusa` and `@medusajs/core-flows`, all at version 2.22.7.
The media dialog (`dashboard/dist/product-media-6BRTQCTM.mjs`) calls `sdk.admin.upload.create` with the new files.
It then calls the product update mutation with the returned URLs as `images` and `thumbnail`.
The create form (`dashboard/dist/product-create-WT2YQ5PU.mjs`) uploads the thumbnail and the other media with the same call before it creates the product.
`sdk.admin.upload.create` (`js-sdk/dist/admin/upload.js`) sends the files in the multipart field `files` to `POST /admin/uploads`.
The middleware of that route (`medusa/dist/api/admin/uploads/middlewares.js`) authorizes `file:create` and reads each file into memory with `multer.memoryStorage()`.
It sets no size limit and no type limit.
The handler (`medusa/dist/api/admin/uploads/route.js`) passes each file as base64 content with `access: "public"` to `uploadFilesWorkflow`, and the File Module returns a public URL at once.
The stock entry point therefore has no product ID, no size cap and no pending state before a URL exists.
I1 adds its own route on the product instead of a file-provider adapter.

**I1 upload contract, implemented on 30 November 2026** ([#54](https://github.com/yegeb/b2b-starter/issues/54)).
`POST /admin/products/:id/image-uploads` takes one raw JPEG or PNG file as the request body, and `Content-Type` names its type.
The stock `/admin` authentication accepts only an Admin user with a session, a bearer token or a secret API key.
A buyer token and a request without credentials get 401.
The route also declares the `product:update` policy of the stock product update route. That policy applies when an application installs RBAC.
The route checks the request in this order, before it writes anything:

1. The product exists. Otherwise the response is 404.
2. `Content-Type` is `image/jpeg` or `image/png`. Otherwise the response is 415.
3. A `Content-Length` above 5 MiB (5,242,880 bytes) gets 413 before the route reads the body.
4. The first 8 bytes match the declared type, by the image patterns of the [WHATWG MIME Sniffing Standard](https://mimesniff.spec.whatwg.org/#matching-an-image-type-pattern). A mismatch gets 415, and an empty body gets 400.

The `reserve-product-image-upload` workflow then inserts an `uploading` row with the upload ID and the product ID.
The row also holds the next `expected_media_version` of the product, the object key and the Admin actor ID.
A transaction-level advisory lock on the product serializes the versions, and a unique index on the product and the version rejects a duplicate.
The API streams the original to the private bucket in `CLOUD_STORAGE_ORIGINALS_BUCKET`, at `products/<product_id>/uploads/<upload_id>.<jpg|png>`.
The object also carries the custom metadata `upload_id`, `product_id` and `expected_media_version`.
The write is one request with the `ifGenerationMatch: 0` precondition, so it never replaces an object.
The API counts the bytes while they stream and stops at 5 MiB plus one byte with 413.
After the bucket stores the object, the `complete-product-image-upload` workflow makes the row `pending` with the object generation, the size and `stored_at`.
The response is then 201 with `product_image_upload`.
When the file fails the size check or the client stops sending, the `discard-product-image-upload` workflow deletes the row at once.
In these cases no object can appear: the installed client reads the whole body before it sends the write, so no write reached Cloud Storage.
Any other write error can follow a write that Cloud Storage stores, also after the client stopped waiting, for example after a timeout or a lost response ([#148](https://github.com/yegeb/b2b-starter/issues/148)).
The `mark-product-image-upload-failed` workflow then keeps the row `uploading` and sets `failed_at` and `failure`, and the response is 500.
When the completion fails, the original exists, so the API keeps the row with `failed_at` in the same way.
The scheduled job `reconcile-product-image-uploads` settles the rows that stay `uploading` ([#149](https://github.com/yegeb/b2b-starter/issues/149)).
Medusa runs it every minute, only in the `worker` and `shared` processes, and one lock lets only one pass run at a time.
The worker process therefore needs `CLOUD_STORAGE_ORIGINALS_BUCKET` and read access to the objects of that bucket.
I2 must grant that access to the runtime identity of the worker.
A row qualifies when its `failed_at` is at least 2 minutes old, twice the 60 s storage request timeout.
A row without `failed_at` qualifies when it is at least 1 hour old, for example after a failed discard or a stopped API process.
No upload request runs that long: Node ends a request whose body takes longer than 300 s, and the storage client sends a write once, without a retry, and stops it after its 60 s request timeout ([#155](https://github.com/yegeb/b2b-starter/issues/155)).
Before the retry was turned off, a write to a port that refused connections never settled, and the client threw an uncaught `AbortError` in a loop (28,361 times in 45 seconds with a 3 s request timeout).
The pass reads the object key of each qualifying row.
When the object exists, the `complete-product-image-upload` workflow makes the row `pending` with the object generation and size.
Otherwise the `discard-product-image-upload` workflow deletes the row.
A failed request can therefore produce a pending upload, as when Cloud Storage stored its original.
`PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB=off` stops the scheduled pass in one process, and the integration suites set it.
`GET /admin/products/:id/image-uploads/:upload_id` returns the row of an upload of that product.
The product images and thumbnail stay unchanged until the worker publishes a result (I4).
The route never calls the File Module.
A single-request upload writes no upload session file, so no file reaches the disk of the API pod.
The installed client 9.0.0 collects a single-request upload in memory before it sends it, and the 5 MiB cap bounds that memory for each request.
The adapter in `apps/backend/src/utils/cloud-storage.ts` wraps the official `@google-cloud/storage` client for I3, I4 and I5.
The environment is its only input: `CLOUD_STORAGE_ORIGINALS_BUCKET` and, for tests, `CLOUD_STORAGE_EMULATOR_HOST`.
Without an emulator, the client uses Application Default Credentials, so the configuration names no key file.
The client reads `STORAGE_EMULATOR_HOST` without the `/storage/v1` path, so the configuration rejects that variable while it names a bucket.

**I1 evidence, observed at runtime on 30 November 2026.**
The local runs used Node 22.23.4, pnpm 9.15.0, PostgreSQL 16.10 and fake-gcs-server 1.56.1 in disposable containers.
`pnpm --filter @b2b-starter/backend test:unit` passed 9 suites with 197 tests, including the adapter configuration and the signature, size and object key tests.
`pnpm test:integration:http` with `CLOUD_STORAGE_EMULATOR_HOST` passed 15 suites with 143 tests.
That count includes the 20 tests of `apps/backend/integration-tests/http/product-image-uploads/product-image-uploads.spec.ts`.
In that run, upload `imgup_01M8PCAGMRMYPMJXC09YTAZQP1` stored the 691-byte synthetic JPEG as generation `1796047454885990` at 14:04:14 UTC, with media version 1.
After the first accepted upload, the suite compares the object, the row, the product images and thumbnails and the `static` directory with their expected state.
The suite also sends these rejected requests, and each one leaves no object and no row:

- a request without credentials and a request with a buyer token (401),
- an upload to a missing product (404),
- a GIF named `.jpg`, a PNG declared as JPEG and an unsupported `Content-Type` (415),
- an empty body (400),
- 5 MiB plus one byte (413).

The 5 MiB plus one byte case passes with `Content-Length` and with a chunked body, and an interrupted upload also leaves no row, without a worker pass.
Three mutations each made the named tests fail: no `Content-Length` check, no discard after a failed stream and no advisory lock.

Five tests cover the uploads that the worker settles, and each test runs the passes itself:

- a write that times out, and a late commit of the object afterwards: the row stays, and the pass makes it `pending` with the generation of the late object,
- a write that fails with no object: the row stays, and the pass deletes it,
- a write to a Cloud Storage that refuses the connection: the request answers with 500 within 10 seconds, the row stays `uploading` with `failed_at` and an `ECONNREFUSED` failure, and the pass deletes it because no object exists,
- a completion that fails: the row stays, and the pass makes it `pending`,
- two rows of a request that stopped, one with an original: the pass stores one and deletes the other.

In each test, a pass within the settle or abandon delay leaves the rows unchanged.
A unit test also checks that a write to a refused connection rejects within 5 seconds.
On commit 2e4338d, a reproduction showed both defects: the original of a late commit stayed with no row, and a failed discard left an `uploading` row that no process read.
Four more mutations each made the named tests fail: a discard after every write error, no abandon delay, a discard after a failed completion, and a failure message read only from `Error` instances.
The `integration` job of the pull request checks starts the same emulator with `.github/actions/start-storage-emulator` and runs the same suite.
[Upload suite](../../../apps/backend/integration-tests/http/product-image-uploads/product-image-uploads.spec.ts) · [Upload route](../../../apps/backend/src/api/admin/products/%5Bid%5D/image-uploads/route.ts) · [Storage adapter](../../../apps/backend/src/utils/cloud-storage.ts)

**Stock Admin uploads, observed in source on 29 November 2026.**
`apps/backend/medusa-config.ts` registers no file module, so Medusa 2.22.7 uses its default `file-local` provider.
That provider writes each upload to the `static` directory of the process that receives it.
Without a `backend_url` option, it returns URLs under `http://localhost:9000/static`.
The installed `@medusajs/file-local/AGENTS.md` calls it a development provider.
In GKE, a stock upload would stay on the disk of one API pod, and a container restart would delete it.
The File Module accepts exactly one provider.
Product export writes its file through the File Module, and product import reads its file through it.
[Application config](../../../apps/backend/medusa-config.ts)

**Decision for I5.** Replace `file-local` with a Cloud Storage provider for every File Module operation, so no upload path depends on pod disk.
Store stock uploads in the catalog bucket under an upload prefix outside the originals trigger, so a stock upload starts no image job.
Keep product import and export files in a private location.
The team selected option (a) of [Decisions needed before milestone 4](README.md#decisions-needed-before-milestone-4) on 29 November 2026, on the condition that it is free: a custom Medusa file provider on the Cloud Storage client library and the API workload identity, for every File Module operation.
The team rejected (b), `@medusajs/file-s3` against the XML API, because it needs an HMAC key in Secret Manager and a pilot, and (c), `file-local`, because a stock upload would disappear with its pod.
Stock uploads skip image processing, as [deviation DV2](10-integration.md#deviations-from-the-architecture-pdf) records.

**I5 file provider contract, implemented on 1 December 2026** ([#124](https://github.com/yegeb/b2b-starter/issues/124)).
`medusa-config.ts` registers `src/modules/file-cloud-storage` as the only File Module provider in every environment, so `file-local` no longer runs.
The provider uses the client of the I1 adapter in `apps/backend/src/utils/cloud-storage.ts`: `CLOUD_STORAGE_EMULATOR_HOST` for local work and tests, Application Default Credentials otherwise, one attempt per request and a 60 s request timeout.
Two more variables name its buckets:

| Variable | Bucket | Access | Key | Cache |
| --- | --- | --- | --- | --- |
| `CLOUD_STORAGE_CATALOG_BUCKET` | Public catalog | A File Module call with `access: "public"`, which is the stock `POST /admin/uploads` route | `stock-uploads/<file id>/<file name>` | `public, max-age=3600` |
| `CLOUD_STORAGE_FILES_BUCKET` | Private files | Every other call, such as product exports, import CSVs and import chunks | `private-files/<file id>/<file name>` | `private, no-store` |

The file ID is `file_<ULID>`, so two uploads with the same name get different objects, and every write is create-only with `ifGenerationMatch: 0`.
A stock upload can be deleted with `DELETE /admin/uploads/:id`, and a cache can serve a deleted public object until its `max-age` ends, so the catalog cache policy is one hour and not `immutable`.
The file name keeps letters, digits, `.`, `_` and `-` of the last path segment, at most 100 characters.
The image function writes derivatives under `products/`, and the originals trigger watches only the originals bucket, so a stock upload starts no image job.
The key also selects the bucket, because the File Module passes only the key.
The provider refuses any other key with `NOT_FOUND`, so `DELETE /admin/uploads/:id` cannot delete a derivative or an original.
The configuration refuses one of the two buckets without the other and the same name for any two of the originals, catalog and files buckets.
Without both buckets the API starts, logs a warning and fails every File Module call, so no file reaches the local disk.

Each File Module operation of Medusa 2.22.7 has one implementation:

- `upload` (Admin media uploads and import chunks) writes the decoded content in one request and returns the object URL.
  A catalog URL is `https://storage.googleapis.com/<bucket>/<key>`, or the same path on the emulator, so the Admin and the storefront load it without the API.
- `getUploadStream` (product export) writes with a resumable upload, so an export needs no memory buffer and no local file.
- `getPresignedUploadUrl` (the Admin import dialog) returns a V4 signed `PUT` URL that expires after 15 minutes.
  The browser sends the CSV directly to the private bucket, so that bucket needs a CORS rule for the Admin origin with the `PUT` method and the `Content-Type` header.
- `getPresignedDownloadUrl` (`GET /admin/uploads/:id` and the export notification) returns the public URL of a catalog object, or the stable path `/admin/file-downloads?key=<key>` of a private object.
  Medusa keeps that URL in the persisted export notification, so it must not expire.
  At each request, the Admin route checks the Admin session or token, refuses with `404` a key outside the `private-files/` prefix or a missing file, and redirects with `302` to a new V4 signed `GET` URL that expires after 5 minutes and downloads as an attachment.
  The Admin serves its dashboard from the API origin, so the notification link sends the Admin session cookie.
- `getDownloadStream` and `getAsBuffer` (the import steps) read the object, and a missing object rejects with `NOT_FOUND` before the caller reads the stream.
- `delete` deletes each object and ignores an object that does not exist.

In GKE, the client signs a URL with the IAM Credentials `signBlob` method of the API service account, so G3 must grant that account `iam.serviceAccounts.signBlob` on itself, with the object roles of both buckets.
The emulator checks no signature, so its client signs with a fixed placeholder and needs no key.
fake-gcs-server answers a signed URL only on its public host, so the CI action, the test README and the local container preview start it with `-public-host 127.0.0.1`, and `pnpm dev` starts it with the hostname of `CLOUD_STORAGE_EMULATOR_HOST`.
The storefront sets `images.unoptimized`, so Next.js loads an image URL without the `remotePatterns` check, and the host rules stay unchanged.
Product images keep their URL in the product, so a later CDN or another public host needs a data migration of the stored URLs.
The default `pnpm dev` setup and the [local container preview](../../local-container-preview.md) start fake-gcs-server with the catalog and files buckets, so Admin uploads, media dialogs, import and export work there too.
[Provider](../../../apps/backend/src/modules/file-cloud-storage/service.ts) · [Downloads](../../../apps/backend/src/modules/file-cloud-storage/downloads.ts) · [Keys](../../../apps/backend/src/modules/file-cloud-storage/keys.ts) · [Storage adapter](../../../apps/backend/src/utils/cloud-storage.ts)

**I5 evidence, observed at runtime on 1 December 2026.**
The local runs used Node 22.23.4, pnpm 9.15.0, PostgreSQL 16 and fake-gcs-server 1.56.1 with `-public-host 127.0.0.1` in disposable containers.
`pnpm --filter @b2b-starter/backend test:unit` passed 16 suites with 309 tests, including the key layout, URL, configuration and unconfigured provider tests in `src/utils/__tests__/file-cloud-storage.unit.spec.ts`.
`apps/backend/integration-tests/http/file-storage/file-storage.spec.ts` passed 11 tests against the emulator after the download route and the one-hour catalog cache policy were added.
It covers a stock upload with its object, type, cache policy and anonymous read, two uploads with the same name, product create and update with uploaded images, refused uploads without credentials and with a buyer token, a repeated delete, and a refused read and delete of a derivative key and a key with `..`.
It also covers an export in the private bucket with its stable notification link and the signed URL of its redirect, `401` for `GET /admin/uploads/:id` without Admin credentials, a buffer and a stream read, `NOT_FOUND` for a missing file, and an import through a signed `PUT` URL whose chunks the import deletes.
For the download route, it moves the clock past the expiry of the first signed URL and checks that the same notification link redirects to a newly signed URL that downloads the export.
It also checks `401` without Admin credentials and with a buyer token, and `404` for a stock upload key, a key with `..`, a derivative key and a missing file.
Before the download route, `pnpm test:integration:http` with `CLOUD_STORAGE_EMULATOR_HOST` and `PUBSUB_EMULATOR_HOST` passed 22 suites with 214 tests, so the I1 upload suite also passes against the emulator with the public host.
fake-gcs-server has no access control, so it cannot refuse an anonymous read of a private object.
The suite checks that the export exists only in the private bucket and that the public URL form of the catalog does not reach it.
The anonymous read of the deployed private bucket remains part of the cluster check.
In that emulator version, a resumable upload takes the type of its last data request, so the export object has `application/octet-stream` there, and the suite checks only its cache policy.

An end-to-end run through the Admin of a local stack (`medusa develop` and `next dev`) used the same emulator, before the download route and the cache policy change:

- Product create with an image stored `stock-uploads/file_01M8R8Q2PBWDETM0Y3N3HK03VF/i5-gradient.png` (121,753 bytes) in the catalog bucket, and the Admin loaded it from the emulator URL.
- The media dialog added `stock-uploads/file_01M8R8R8XDSAP3DSXKDCBW3A6V/i5-media-dialog.png`.
- The storefront product page loaded both images and the seeded catalog images.
- Export wrote `private-files/file_01M8R8SQK5AEKA5HKSWRYYEFJJ/1796110868069-product-exports.csv` (26,774 bytes) to the files bucket only, and the notification linked a signed URL with a one-hour expiry.
- Import of that CSV sent the browser's `PUT` to its signed URL, reported 9 products to update, and deleted its chunk after the confirmation.
- The backend `static` directory kept only its 10 committed files.

**I3 image function, implemented on 30 November 2026** ([#56](https://github.com/yegeb/b2b-starter/issues/56)).
The function `processProductImage` in `apps/functions` takes the `google.cloud.storage.object.v1.finalized` CloudEvent of the originals bucket.
It reads three buckets from the environment: `CLOUD_STORAGE_ORIGINALS_BUCKET`, `CLOUD_STORAGE_CATALOG_BUCKET` and `CLOUD_STORAGE_IMAGE_RESULTS_BUCKET`.
The configuration refuses two equal names, because a derivative in the originals bucket would start a new job and a result in the catalog bucket would be public.
The Cloud Storage client follows the policy of the API adapter: `CLOUD_STORAGE_EMULATOR_HOST` for tests, Application Default Credentials otherwise, one attempt per request and a 60 s request timeout.
The functions package keeps a framework-free copy of the adapter, and both test suites read `apps/functions/fixtures/cloud-storage/v1/config-cases.json`.
Both suites also read `apps/functions/fixtures/images/v1/originals.json`, so the API writes the original keys that the function parses.

The function keys every object by the original and its generation:

| Object | Bucket | Key |
| --- | --- | --- |
| Original | Private originals | `products/<product_id>/uploads/<upload_id>.<jpg\|png>` |
| Derivative | Public catalog | `products/<product_id>/uploads/<upload_id>/<generation>/<320\|1024>.webp` |
| Result | Private results | `products/<product_id>/uploads/<upload_id>/<generation>.json` |

The function handles one event in this order:

1. An event that does not decode, an object of another bucket or a key outside the original layout is logged and acknowledged without a write.
2. When the result of the generation exists, the event is a replay. The function acknowledges it without a read or a write.
3. An event older than 23 hours gets a failed result with `EXPIRED`, so the retries of one event end before the 24-hour Eventarc retry window.
4. The custom metadata `product_id` and `upload_id` must match the key (`METADATA_MISMATCH`), and the object type must be the type of the key extension (`UNSUPPORTED_MEDIA_TYPE`).
5. An event size above 5 MiB gets `FILE_TOO_LARGE` without a read. The read of the event generation stops at 5 MiB plus one byte, and a generation that no longer exists gets `ORIGINAL_NOT_FOUND`.
6. The conversion checks the bytes: `EMPTY_FILE`, `SIGNATURE_MISMATCH` (the WHATWG patterns of I1), `INVALID_IMAGE` for a header or pixel data that does not decode, and `DECODED_TOO_LARGE` above 16,000,000 pixels.
   The pixel check reads only the header, so a decompression bomb is rejected before its pixels are decoded.
7. Each derivative is the upright image, scaled down without upscaling to fit a square box of 320 or 1024 pixels, as lossy WebP (quality 82, lossless alpha) without metadata.
   A derivative above 256 KiB (320 px) or 2 MiB (1024 px), or larger than its box, gets `OUTPUT_TOO_LARGE`.
8. The function writes both derivatives, and then the `succeeded` result with the generation, size, dimensions and MD5 digest of each derivative.
   A failed check of the original writes only a `failed` result with the code and a redacted reason, so no catalog image exists for a rejected original.

Every write is create-only with `ifGenerationMatch: 0`, so the function never replaces an object and a public derivative never changes.
A replay after a partial write converts the same bytes with the same encoder settings and the same libvips build.
When a derivative key exists with the same MD5 digest and size, the function keeps the stored object.
An earlier attempt with another libvips build, for example before a redeployment, can leave other bytes at the key ([#163](https://github.com/yegeb/b2b-starter/issues/163)).
When the stored object has the type, the `product_id`, `upload_id` and `original_generation` metadata of this generation and fits the byte cap, the function keeps it, names it in the result and logs `DERIVATIVE_KEPT`.
Only an object of another original at a derivative key gets `DERIVATIVE_CONFLICT`, and that failure can follow the write of the other derivative.
When a second delivery of the same generation finds the result already written, it acknowledges the event as a duplicate.
A failed Cloud Storage request throws, so the trigger delivers the event again.
A decoder error is `INVALID_IMAGE`, except when libvips or its JPEG or PNG decoder cannot allocate memory, or libvips cannot start a thread or map memory.
Such an error is a property of the instance, not of the bytes, so it also throws with `CONVERSION_ERROR` and the trigger delivers the event again.
I2 must therefore enable retries on the trigger.
A retry can still fail until the age bound, so I4 must also handle an upload without a result.
`apps/functions/fixtures/images/v1/results.json` holds one result of each status for the worker tests of I4.
The derivative sizes and digests of its `succeeded` result come from the emulator run below.
The memory and time pilot of the 16-megapixel cap belongs to P3.
[Image function](../../../apps/functions/src/image/function.ts) · [Conversion](../../../apps/functions/src/image/convert.ts) · [Result keys](../../../apps/functions/src/image/result.ts)

**I3 evidence, observed at runtime on 30 November 2026.**
The local runs used Node 22.23.4, pnpm 9.15.0, sharp 0.35.5 and fake-gcs-server 1.56.1 in a disposable container.
`pnpm --filter @b2b-starter/functions test:unit` passed 12 files with 184 tests in a later run on the same day, with Node 22.17.0.
The unit tests generate every image, so no test reads a photo or a customer file.
They cover the sizes, the aspect ratio, no upscaling, the alpha channel, the EXIF orientation, the removed metadata and identical bytes for the same input.
They also cover each failure code, the exact pixel cap, a real 4001 x 4000 PNG, a forged PNG header of 60,000 x 60,000 pixels, and truncated JPEG and PNG files.
An in-memory store with create-only semantics covers the write order, replays, a lost response after a derivative or a result write, two concurrent deliveries, a new generation of the same key and a retry after each failed storage request.
A sharp boundary that throws the libvips out-of-memory and thread-creation errors and the JPEG and PNG decoder "Insufficient memory" errors covers the `CONVERSION_ERROR` retry: the function writes no result and no catalog object, and the redelivery succeeds.
`pnpm --filter @b2b-starter/functions test:emulator` with `CLOUD_STORAGE_EMULATOR_HOST` and `PUBSUB_EMULATOR_HOST` passed 2 files with 20 tests, 11 of them in `test/image.emulator.test.ts`.
That suite sends the binary CloudEvent of a storage trigger to the registered function behind the Functions Framework server.
In that run, upload `imgup_i3mx3l3v8sb0b91e1` stored a 52,227-byte synthetic 2000 x 1500 JPEG as generation `1796062278272069`.
The function wrote the 320 px derivative (1,080 bytes, generation `1796062278377759`) and the 1024 px derivative (7,928 bytes, generation `1796062278381744`), and then the result.
A replay wrote nothing.
After the test deleted the result, another replay converted the original again, kept both derivative generations and wrote a result with the same derivatives.
A PNG named `.jpg`, corrupt JPEG bytes, a GIF object type, a PNG above 16 megapixels and an object above 5 MiB each got a failed result and no catalog object, also after a replay.
A deleted original got `ORIGINAL_NOT_FOUND`.
Five mutations each made the named unit tests fail: no MD5 check of an existing derivative, no `withoutEnlargement`, no replay check before the read, no event size check and a conflict for every derivative of an earlier attempt with other bytes.
The `function-triggers` job of the pull request checks starts the same storage emulator with `.github/actions/start-storage-emulator` and runs the same suites.
[Unit tests](../../../apps/functions/src/image/function.test.ts) · [Emulator suite](../../../apps/functions/test/image.emulator.test.ts)

**I4 worker contract, implemented on 1 December 2026** ([#57](https://github.com/yegeb/b2b-starter/issues/57)).
The scheduled job `reconcile-product-image-uploads` runs a second pass after the I1 settle pass, every minute, in the `worker` and `shared` processes.
The pass reads `CLOUD_STORAGE_IMAGE_RESULTS_BUCKET` and `CLOUD_STORAGE_CATALOG_BUCKET`, and it does nothing unless both are set.
I2 must therefore grant the runtime identity of the worker read access to the objects of the results bucket and of the catalog bucket.
`PRODUCT_IMAGE_UPLOAD_RECONCILIATION_JOB=off` stops both passes in one process.

The pass reads each `pending` upload in `id` order.
It takes the media lock of the product (`product_media:<product_id>`) with the Locking Module, which uses Redis when `REDIS_URL` is set.
The `reserve-product-image-upload` workflow of the API holds the same lock while it inserts a new upload, so no upload of the product can appear between the decision and the publication.
Under that lock it reads the upload again and decides with the other uploads of the product:

1. The current upload of a product is its upload with the highest `expected_media_version`.
2. When a newer upload has an original (any status except `uploading`), the upload becomes `superseded` with `superseded_by`.
   The pass does not read its result, so a late result of a replaced image never changes the product.
3. When every newer upload is still `uploading`, the pass leaves the upload for a later pass, because the API can still discard those rows.
4. The current upload reads its result at `products/<product_id>/uploads/<upload_id>/<generation>.json`.
   The pass takes the key and the generation from the upload row, never from the event or the result.

The result must have version 1 and name the bucket, key, generation, product and upload of the stored original.
A `succeeded` result must name the two derivative keys of that generation in the configured catalog bucket, in the order 320 and 1024.
Each derivative must be `image/webp` within the byte cap and the box of its size.
The pass then reads the metadata of each derivative.
The generation, type, size and MD5 digest must equal the values in the result.
The pass ends the upload in one of these states, and `processed_at` records the time:

| Case | Status | Code |
| --- | --- | --- |
| No result yet | stays `pending` | - |
| No result 25 hours after `stored_at`. Eventarc stops delivery after 24 hours, and I3 writes `EXPIRED` after 23 hours. | `failed` | `RESULT_MISSING` |
| A `failed` result | `failed` | The I3 code, for example `DECODED_TOO_LARGE`, and its redacted reason |
| A result that does not parse or does not describe the upload | `failed` | `INVALID_RESULT` |
| A derivative that is not the object of the result | `failed` | `DERIVATIVE_MISMATCH` |
| A deleted product | `failed` | `PRODUCT_NOT_FOUND` |
| A valid `succeeded` result | `published` | - |

For a valid result, the `publish-product-image-upload` workflow updates the product through the core `updateProductsWorkflow`.
The 1024 px derivative becomes the thumbnail and the first image.
The pass removes the images under `products/<product_id>/uploads/` of earlier uploads and keeps every other image in its order, for example the seeded images and stock Admin uploads.
Each kept image keeps its ID, so the product module updates it in place and its variant image links stay.
The workflow then marks the upload `published` with `result_generation` and `image_url`.
If that last step fails, the core workflow restores the product and the upload stays `pending`.

The thumbnail is the 1024 px derivative, as the seeded catalog uses one image for both fields.
A separate 320 px thumbnail showed the same picture twice in the Admin media list.
The storefront also shows a thumbnail at the full width of a product card, up to 440 CSS pixels, so a 320 px thumbnail is blurred on a high-density screen.
The 320 px derivative stays in the catalog for a later responsive image.

PostgreSQL and Cloud Storage hold every state, so a pass after a worker restart repeats the same decisions.
When the worker stops after the product update and before it marks the upload, the next pass applies the same images again and marks the upload.
A failed storage request leaves the upload `pending` for the next pass.
`GET /admin/products/:id/image-uploads/:upload_id` returns the status, `processing_error_code`, `processing_error`, `superseded_by` and `image_url`, so the merchant sees a failed upload.

The storefront sets `images.unoptimized`, so Next.js loads the catalog URL without the `remotePatterns` check.
The emulator URL `http://127.0.0.1:<port>/<bucket>/...` and the Cloud Storage URL `https://storage.googleapis.com/<bucket>/...` therefore load without a change to the host rules, and I4 keeps them unchanged.
[Result checks](../../../apps/backend/src/modules/product-media/results.ts) · [Worker pass](../../../apps/backend/src/workflows/product-media/reconcile-results.ts) · [Publish workflow](../../../apps/backend/src/workflows/product-media/workflows/publish-product-image-upload.ts)

**I4 evidence, observed at runtime on 1 December 2026.**
The local runs used Node 22.23.4, pnpm 9.15.0, PostgreSQL 16, Redis 7 and fake-gcs-server 1.56.1 with `-public-host 127.0.0.1` in disposable containers.
`pnpm --filter @b2b-starter/backend test:unit` passed 18 suites with 370 tests.
That count includes `src/workflows/product-media/__tests__/results.unit.spec.ts`, which reads `apps/functions/fixtures/images/v1/results.json` and covers the keys, each result check, the current-upload decision and the image list.
`pnpm test:integration:http` with `CLOUD_STORAGE_EMULATOR_HOST` and `PUBSUB_EMULATOR_HOST` passed 24 suites with 246 tests.
The 13 tests of `apps/backend/integration-tests/http/product-image-results/product-image-results.spec.ts` upload each original through the I1 route and write the derivatives and result of I3, create-only.
They cover an on-time result, a late older result after the newer image published, an older result that arrives before the newer one, a second publication, a newer upload that is still `uploading`, a reservation during a publication, a restart after the product update, a failed last step, a failed result, a result of another upload, a derivative with another digest, a missing result after the deadline and a deleted product.
Two mutations each made the named tests fail: no current-upload decision (3 tests) and no derivative check (1 test).

An end-to-end run used a local stack with one API (`MEDUSA_WORKER_MODE=server`), one worker (`MEDUSA_WORKER_MODE=worker`) on Redis, the image function behind the Functions Framework, the storefront and the emulator.
A script uploaded synthetic 1200 x 900 PNG originals through the I1 route and sent the storage event of each original to the function.

- Upload `imgup_01M8RTFY252YP1P35D6TB8FHQT` (version 1, 13,271 bytes, generation `1796129421414686`) published.
  The Admin media list and the storefront product page showed its 1024 px derivative as the thumbnail and the first image, before the two seeded images.
- Upload `imgup_01M8RTJQZ36HAR9Q5DF3VZQGR4` (version 2, generation `1796129513463603`) and upload `imgup_01M8RTJR8XQHY9EXA0V6HBM2WN` (version 3, generation `1796129513766011`) then replaced it.
  Only the event of version 3 was sent. The next pass published version 3 and marked version 2 `superseded` by version 3.
- The event of version 2 was then sent late. The function wrote its result (generation `1796129526798886`) and both derivatives (2,358 and 8,140 bytes).
  The product kept the version 3 image, and version 2 stayed `superseded`.
- After a reload, the Admin product page, the storefront product page and the storefront product list showed the version 3 image.
- The worker was stopped and started again. After two more scheduled passes, the upload rows and the product images were unchanged, and both pages still showed the version 3 image after a reload.

**Proposed I2–I4 contract.** Accept JPEG and PNG initially. Start with a 5 MiB upload cap and a 16-megapixel decoded cap. Produce bounded 320 px and 1024 px derivatives without upscaling. Use the source generation in every derivative and result key. The function writes a success result only after both objects exist. The worker checks the current upload ID under a product-scoped lock before attachment. Verify dimensions, MIME, stale-result handling and a worker restart between reading the result and updating the product. The merchant sees a failed state for rejected inputs. Size limits require a memory/time pilot within P3. Use the same project and `us-central1` for the originals bucket, storage trigger and function. [Direct storage events](https://docs.cloud.google.com/run/docs/triggering/storage-triggers) · [Generation preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions)

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| I1 · Backend | A2 | Trace the actual Medusa Admin upload and product attachment calls. Design the file-provider adapter or upload route around that entry point. Record merchant authorization, product association, size/type limits and a pending upload ID. Complete a synthetic upload without depending on the serving pod's filesystem. Implemented on 30 November 2026. The Admin upload trace, the I1 upload contract and the I1 evidence above record the result. |
| I2 · Infrastructure | I1, G2, G3 | Assign separate access-controlled buckets. Place the original bucket, trigger and function in compatible locations. Scope finalization to originals. Set zero minimum and two maximum function instances. Grant trigger delivery and runtime roles independently. Grant the worker read access to the originals, for the I1 upload reconciliation, and to the objects of the results and catalog buckets, for the I4 result reconciliation. Verify a new original triggers exactly one logical job and a derivative creates no new job. |
| I3 · Backend | I1 for local development, I2 for deployed verification | Validate media contents, decoded dimensions and output limits. Generate catalog sizes and a private success/failure result keyed by original object and generation. Replay the same generation and inject invalid media. Verify stable derivatives or a bounded failure with no published image. Implemented locally on 30 November 2026. The I3 image function and the I3 evidence above record the result. The deployed verification follows I2. |
| I4 · Backend + frontend | Local I3 and R2 for implementation, deployed I2–I3 and K3 for cloud verification | Reconcile private results from the worker. Publish only the current upload's output through the product workflow. Check the storefront hostname rules. Replace an image, deliver its older result late and inspect the product thumbnail. The newer product image remains visible after refresh and worker restart. Implemented locally on 1 December 2026. The I4 worker contract and the I4 evidence above record the result. The deployed generation pair passed in the P3 run on 4 December 2026 ([results](../../../loadtest/results/README.md#reconciliation-of-the-full-run)). The late older result, the worker restart and the product thumbnail were checked locally only. |
| I5 · Backend + infrastructure ([#124](https://github.com/yegeb/b2b-starter/issues/124)) | I1 and the upload provider decision for local work, G2, G3 and K3 for deployed verification | Replace the default `file-local` provider with the selected Cloud Storage provider for every File Module operation. Write stock Admin uploads under the catalog upload prefix and keep product import and export files private. Check the storefront image host rules. Verify locally against a storage emulator that the provider's client supports. Implemented locally on 1 December 2026. The I5 file provider contract and the I5 evidence above record the result. In the cluster, run two API replicas and upload an image through the Admin product create and media dialogs. Open the product through each replica and the storefront, then again after a restart of the receiving pod. The image loads from its Cloud Storage URL each time. Check that the pod's local `static` directory stays empty and that an anonymous read of an export file fails. |

**Evidence.** Retain the synthetic upload ID, object generations, sizes, timestamps and final catalog URL. Verify anonymous reads of catalog derivatives and stock uploads, and denied reads of originals, processing results and private File Module objects. If project policies restrict public objects, record the supported catalog delivery path and reprice it before changing the design. [Storage triggers](https://docs.cloud.google.com/run/docs/triggering/storage-triggers) · [Storage access](https://cloud.google.com/storage/docs/access-control)
