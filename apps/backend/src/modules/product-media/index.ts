import { Module } from "@medusajs/framework/utils";
import ProductMediaModuleService from "./service";

export const PRODUCT_MEDIA_MODULE = "product_media";

export default Module(PRODUCT_MEDIA_MODULE, {
  service: ProductMediaModuleService,
});

export * from "./originals";
export { ProductImageUploadStatus } from "./models";
export { productMediaLockKey } from "./service";
export type {
  MarkProductImageUploadStoredInput,
  ProductImageUploadRecord,
  ProductMediaModuleOptions,
  ReserveProductImageUploadInput,
} from "./service";
export type { ProductMediaModuleService };
