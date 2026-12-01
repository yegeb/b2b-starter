import { ModuleProvider, Modules } from "@medusajs/framework/utils";
import CloudStorageFileService from "./service";

/** The Cloud Storage provider of the File Module. See `service.ts`. */
export default ModuleProvider(Modules.FILE, {
  services: [CloudStorageFileService],
});
