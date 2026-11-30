import { CloudStorageBucket, createCloudStorageClient } from "../shared/cloud-storage.ts";
import { buildImageFunctionConfig, type ImageFunctionConfig } from "./config.ts";
import { createImageFunction, type ImageFunction } from "./function.ts";

export * from "./config.ts";
export * from "./convert.ts";
export * from "./function.ts";
export * from "./originals.ts";
export * from "./result.ts";

/** The name of the image function for `functions.cloudEvent` and deployment. */
export const PRODUCT_IMAGE_FUNCTION_NAME = "processProductImage";

/** The image function on the Cloud Storage buckets of `config`. */
export const createProductImageFunction = (
  config: ImageFunctionConfig
): ImageFunction => {
  const storage = createCloudStorageClient(config.client);
  return createImageFunction({
    name: PRODUCT_IMAGE_FUNCTION_NAME,
    originals: new CloudStorageBucket(storage, config.buckets.originals),
    catalog: new CloudStorageBucket(storage, config.buckets.catalog),
    results: new CloudStorageBucket(storage, config.buckets.results),
  });
};

let instance: ImageFunction | undefined;

/**
 * The registered entry point. It reads the environment on the first event,
 * so another function deployed from this package needs no image buckets.
 */
export const processProductImage = async (cloudEvent: unknown): Promise<void> => {
  instance ??= createProductImageFunction(buildImageFunctionConfig());
  await instance.cloudEventFunction(cloudEvent);
};
