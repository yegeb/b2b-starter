/**
 * Pub/Sub-triggered functions of the B2B starter.
 *
 * Task E4 adds the shared trigger in `./shared`. The notification function
 * (N2) and the quote document function (Q2) register their handlers here
 * with `functions.cloudEvent` and `createPubSubTrigger`.
 */
export * from "./shared/index.ts";
