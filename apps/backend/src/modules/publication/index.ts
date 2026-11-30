import { Module } from "@medusajs/framework/utils";
import PublicationModuleService from "./service";

export const PUBLICATION_MODULE = "publication";

export default Module(PUBLICATION_MODULE, {
  service: PublicationModuleService,
});

export * from "./envelopes";
export * from "./failures";
export * from "./notifications";
export * from "./outbox-store";
export * from "./publisher";
export * from "./publisher-host";
export * from "./retry";
export * from "./transport";
export { PublicationIntentStatus } from "./models";
export type {
  PublicationIntentModuleOptions,
  StagedPublicationIntents,
} from "./service";
export type { PublicationModuleService };
