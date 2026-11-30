import { QUOTE_MODULE } from "./src/modules/quote";
import { APPROVAL_MODULE } from "./src/modules/approval";
import { COMPANY_MODULE } from "./src/modules/company";
import { PUBLICATION_MODULE } from "./src/modules/publication";
import { buildPublicationPublisherConfig } from "./src/utils/pubsub-config";
import { buildRedisConfig } from "./src/utils/redis-config";
import { resolveRuntimeRole } from "./src/utils/runtime-role";
import { loadEnv, defineConfig } from "@medusajs/framework/utils";

loadEnv(process.env.NODE_ENV || "development", process.cwd());

// Sessions, event bus, workflow engine and locks use Redis only when REDIS_URL
// is set. See src/utils/redis-config.ts.
const redis = buildRedisConfig();

// MEDUSA_WORKER_MODE selects the process role: server (API), worker or shared
// (both, the default). The worker serves no Admin. Every role reads the same
// JWT_SECRET and COOKIE_SECRET. See src/utils/runtime-role.ts.
const role = resolveRuntimeRole();

// The worker publishes pending publication intents to Pub/Sub when
// PUBSUB_PROJECT_ID is set. The server role never publishes. The publication
// module and the quote module each run one publisher for their own outbox
// table. See src/utils/pubsub-config.ts.
const publisher = buildPublicationPublisherConfig();

module.exports = defineConfig({
  admin: role.admin,
  projectConfig: {
    databaseUrl: process.env.DATABASE_URL,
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
    [COMPANY_MODULE]: {
      resolve: "./modules/company",
    },
    // Quotes and their sent revisions. Each revision is the outbox row of a
    // quote document request. See src/modules/quote/service.ts.
    [QUOTE_MODULE]: {
      resolve: "./modules/quote",
      options: { publisher },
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
  },
});
