import { QUOTE_MODULE } from "./src/modules/quote";
import { APPROVAL_MODULE } from "./src/modules/approval";
import { COMPANY_MODULE } from "./src/modules/company";
import { PUBLICATION_MODULE } from "./src/modules/publication";
import { PRODUCT_MEDIA_MODULE } from "./src/modules/product-media";
import { SEARCH_REFRESH_MODULE } from "./src/modules/search-refresh";
import { buildCachingConfig } from "./src/utils/caching-config";
import { buildCloudStorageConfig } from "./src/utils/cloud-storage";
import { buildDatabasePoolOptions } from "./src/utils/database-pool";
import { buildDatabaseDriverOptions } from "./src/utils/database-tls";
import { buildPublicationPublisherConfig } from "./src/utils/pubsub-config";
import { buildRedisConfig } from "./src/utils/redis-config";
import { resolveRuntimeRole } from "./src/utils/runtime-role";
import { installUnstoredWorkflowLoadSkip } from "./src/utils/unstored-workflow-load";
import { loadEnv, defineConfig, Modules } from "@medusajs/framework/utils";

loadEnv(process.env.NODE_ENV || "development", process.cwd());

// A workflow without the `store` option never saves a checkpoint, so its
// runs skip the checkpoint read (a workflow_execution query and a Redis GET
// each). See src/utils/unstored-workflow-load.ts.
installUnstoredWorkflowLoadSkip();

// Sessions, event bus, workflow engine and locks use Redis only when REDIS_URL
// is set. See src/utils/redis-config.ts.
const redis = buildRedisConfig();

// The Caching Module keeps Medusa's cached reads in a separate Redis server
// when CACHE_REDIS_URL is set. It never shares the Redis of REDIS_URL. See
// src/utils/caching-config.ts.
const caching = buildCachingConfig();

// MEDUSA_WORKER_MODE selects the process role: server (API), worker or shared
// (both, the default). The worker serves no Admin. Every role reads the same
// JWT_SECRET and COOKIE_SECRET. See src/utils/runtime-role.ts.
const role = resolveRuntimeRole();

// The worker publishes pending publication intents to Pub/Sub when
// PUBSUB_PROJECT_ID is set. The server role never publishes. The publication
// module and the quote module each run one publisher for their own outbox
// table. See src/utils/pubsub-config.ts.
const publisher = buildPublicationPublisherConfig();

// Merchant product image uploads write originals to the private Cloud Storage
// bucket in CLOUD_STORAGE_ORIGINALS_BUCKET. The File Module writes stock Admin
// uploads to CLOUD_STORAGE_CATALOG_BUCKET and other files, such as product
// imports and exports, to CLOUD_STORAGE_FILES_BUCKET. The quote document routes
// read the private bucket in CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET.
// CLOUD_STORAGE_EMULATOR_HOST selects a local emulator. See
// src/utils/cloud-storage.ts.
const cloudStorage = buildCloudStorageConfig();

// DATABASE_CA_CERT_FILE turns on verified TLS to PostgreSQL for every database
// connection. Unset, Medusa keeps its own TLS choice. See
// src/utils/database-tls.ts.
//
// DATABASE_POOL_MAX sets the connection pool size of this process. Unset,
// knex allows ten connections. See src/utils/database-pool.ts.
const databaseTls = buildDatabaseDriverOptions();
const databasePool = buildDatabasePoolOptions();
const databaseDriverOptions =
  databaseTls || databasePool
    ? { ...databaseTls, ...(databasePool ? { pool: databasePool } : {}) }
    : undefined;

module.exports = defineConfig({
  admin: role.admin,
  featureFlags: caching.featureFlags,
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
    ...(databaseDriverOptions ? { databaseDriverOptions } : {}),
    workerMode: role.workerMode,
    http: {
      storeCors: process.env.STORE_CORS!,
      adminCors: process.env.ADMIN_CORS!,
      authCors: process.env.AUTH_CORS!,
      jwtSecret: process.env.JWT_SECRET,
      cookieSecret: process.env.COOKIE_SECRET,
    },
    ...redis.projectConfig,
  },
  modules: {
    ...redis.modules,
    ...caching.modules,
    [COMPANY_MODULE]: {
      resolve: "./modules/company",
    },
    // Quotes and their sent revisions. Each revision is the outbox row of a
    // quote document request. See src/modules/quote/service.ts. The document
    // routes read the PDFs from storage: see src/modules/quote/documents.ts.
    [QUOTE_MODULE]: {
      resolve: "./modules/quote",
      options: { publisher, storage: cloudStorage },
    },
    [APPROVAL_MODULE]: {
      resolve: "./modules/approval",
    },
    // Durable publication intents for approval requests and placed orders,
    // and their worker publisher. See src/modules/publication/envelopes.ts
    // and src/modules/publication/publisher.ts.
    [PUBLICATION_MODULE]: {
      resolve: "./modules/publication",
      options: { publisher },
    },
    // Merchant product image uploads and their originals bucket. See
    // src/modules/product-media/originals.ts.
    [PRODUCT_MEDIA_MODULE]: {
      resolve: "./modules/product-media",
      options: { storage: cloudStorage },
    },
    // The only File Module provider, in every environment. It replaces the
    // default file-local provider, so no file reaches the local disk. See
    // src/modules/file-cloud-storage/service.ts.
    [Modules.FILE]: {
      resolve: "@medusajs/medusa/file",
      options: {
        providers: [
          {
            resolve: "./src/modules/file-cloud-storage",
            id: "cloud-storage",
            options: { storage: cloudStorage },
          },
        ],
      },
    },
    // Checkpoints of the worker pass that refreshes product search documents
    // after a price list starts or ends. See
    // src/workflows/search/price-list-schedule-pass.ts.
    [SEARCH_REFRESH_MODULE]: {
      resolve: "./modules/search-refresh",
    },
  },
});
