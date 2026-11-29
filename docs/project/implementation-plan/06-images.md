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
The team selects the provider from the options in [Decisions needed before milestone 04](README.md#decisions-needed-before-milestone-04).
Stock uploads skip image processing, as [deviation DV2](10-integration.md#deviations-from-the-architecture-pdf) records.

**Proposed I2–I4 contract.** Accept JPEG and PNG initially. Start with a 5 MiB upload cap and a 16-megapixel decoded cap. Produce bounded 320 px and 1024 px derivatives without upscaling. Use the source generation in every derivative and result key. The function writes a success result only after both objects exist. The worker checks the current upload ID under a product-scoped lock before attachment. Verify dimensions, MIME, stale-result handling and a worker restart between reading the result and updating the product. The merchant sees a failed state for rejected inputs. Size limits require a memory/time pilot within P3. Use the same project and `us-central1` for the originals bucket, storage trigger and function. [Direct storage events](https://docs.cloud.google.com/run/docs/triggering/storage-triggers) · [Generation preconditions](https://docs.cloud.google.com/storage/docs/request-preconditions)

| ID · owner | Depends on | Task and acceptance evidence |
| --- | --- | --- |
| I1 · Backend | A2 | Trace the actual Medusa Admin upload and product attachment calls. Design the file-provider adapter or upload route around that entry point. Record merchant authorization, product association, size/type limits and a pending upload ID. Complete a synthetic upload without depending on the serving pod's filesystem. |
| I2 · Infrastructure | I1, G2, G3 | Assign separate access-controlled buckets. Place the original bucket, trigger and function in compatible locations. Scope finalization to originals. Set zero minimum and two maximum function instances. Grant trigger delivery and runtime roles independently. Verify a new original triggers exactly one logical job and a derivative creates no new job. |
| I3 · Backend | I1 for local development, I2 for deployed verification | Validate media contents, decoded dimensions and output limits. Generate catalog sizes and a private success/failure result keyed by original object and generation. Replay the same generation and inject invalid media. Verify stable derivatives or a bounded failure with no published image. |
| I4 · Backend + frontend | Local I3 and R2 for implementation, deployed I2–I3 and K3 for cloud verification | Reconcile private results from the worker. Publish only the current upload's output through the product workflow. Check the storefront hostname rules. Replace an image, deliver its older result late and inspect the product thumbnail. The newer product image remains visible after refresh and worker restart. |
| I5 · Backend + infrastructure ([#124](https://github.com/yegeb/b2b-starter/issues/124)) | I1 and the upload provider decision for local work, G2, G3 and K3 for deployed verification | Replace the default `file-local` provider with the selected Cloud Storage provider for every File Module operation. Write stock Admin uploads under the catalog upload prefix and keep product import and export files private. Check the storefront image host rules. Verify locally against a storage emulator that the provider's client supports. In the cluster, run two API replicas and upload an image through the Admin product create and media dialogs. Open the product through each replica and the storefront, then again after a restart of the receiving pod. The image loads from its Cloud Storage URL each time. Check that the pod's local `static` directory stays empty and that an anonymous read of an export file fails. |

**Evidence.** Retain the synthetic upload ID, object generations, sizes, timestamps and final catalog URL. Verify anonymous reads of catalog derivatives and stock uploads, and denied reads of originals, processing results and private File Module objects. If project policies restrict public objects, record the supported catalog delivery path and reprice it before changing the design. [Storage triggers](https://docs.cloud.google.com/run/docs/triggering/storage-triggers) · [Storage access](https://cloud.google.com/storage/docs/access-control)
