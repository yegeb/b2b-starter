import { Module } from "@medusajs/framework/utils";
import PublicationModuleService from "./service";

export const PUBLICATION_MODULE = "publication";

export default Module(PUBLICATION_MODULE, {
  service: PublicationModuleService,
});

export * from "./envelopes";
export * from "./failures";
export * from "./publisher";
export * from "./retry";
export * from "./transport";
export { PublicationIntentStatus } from "./models";
export type {
  ClaimedPublicationIntent,
  ClaimPublicationIntentsInput,
  PublicationIntentModuleOptions,
  ReplayedPublicationIntent,
  ReplayedPublicationIntents,
  ReplayPublicationIntentsInput,
  StagedPublicationIntents,
} from "./service";
export type { PublicationModuleService };
