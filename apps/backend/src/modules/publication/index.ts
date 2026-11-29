import { Module } from "@medusajs/framework/utils";
import PublicationModuleService from "./service";

export const PUBLICATION_MODULE = "publication";

export default Module(PUBLICATION_MODULE, {
  service: PublicationModuleService,
});

export * from "./envelopes";
export { PublicationIntentStatus } from "./models";
export type { StagedPublicationIntents } from "./service";
export type { PublicationModuleService };
