import CachingModule from "@medusajs/medusa/caching";
import registerInProcessInvalidation from "./in-process-invalidation";

/**
 * Medusa's Caching Module with one change: it clears cache entries in the
 * process that emits an event, and never queues a job for that (#338). See
 * `in-process-invalidation.ts`. The service, the providers and the options
 * are Medusa's.
 */
export default {
  ...CachingModule,
  loaders: [...(CachingModule.loaders ?? []), registerInProcessInvalidation],
};
