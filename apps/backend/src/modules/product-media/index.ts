import { Module } from "@medusajs/framework/utils";
import ProductMediaModuleService from "./service";

export const PRODUCT_MEDIA_MODULE = "product_media";

export default Module(PRODUCT_MEDIA_MODULE, {
  service: ProductMediaModuleService,
});

export * from "./originals";
export * from "./results";
export { ProductImageUploadStatus } from "./models";
export {
  PRODUCT_IMAGE_UPLOAD_FAILURE_MAX_LENGTH,
  productMediaLockKey,
} from "./service";
export type {
  ListPendingProductImageUploadsInput,
  ListUnsettledProductImageUploadsInput,
  MarkProductImageUploadFailedInput,
  MarkProductImageUploadProcessingFailedInput,
  MarkProductImageUploadPublishedInput,
  MarkProductImageUploadSupersededInput,
  MarkProductImageUploadStoredInput,
  ProductImageUploadRecord,
  ProductMediaModuleOptions,
  ReserveProductImageUploadInput,
} from "./service";
export type { ProductMediaModuleService };
