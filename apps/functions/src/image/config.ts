import {
  buildCloudStorageClientConfig,
  CloudStorageConfigError,
  parseBucketName,
  type CloudStorageClientConfig,
} from "../shared/cloud-storage.ts";

/**
 * The environment of the image function (CMPE 48A task I3).
 *
 * | Variable                             | Use                                                  |
 * | ------------------------------------ | ---------------------------------------------------- |
 * | `CLOUD_STORAGE_ORIGINALS_BUCKET`     | Private originals. The trigger bucket. Read only.    |
 * | `CLOUD_STORAGE_CATALOG_BUCKET`       | Public catalog. The function writes derivatives.     |
 * | `CLOUD_STORAGE_IMAGE_RESULTS_BUCKET` | Private results. The function writes results.        |
 * | `CLOUD_STORAGE_EMULATOR_HOST`        | `host:port` of a local emulator. Unset: Cloud Storage. |
 *
 * The three buckets must differ. A derivative in the originals bucket would
 * start a new job, and a result in the catalog bucket would be public.
 */

export const CLOUD_STORAGE_ORIGINALS_BUCKET_ENV = "CLOUD_STORAGE_ORIGINALS_BUCKET";
export const CLOUD_STORAGE_CATALOG_BUCKET_ENV = "CLOUD_STORAGE_CATALOG_BUCKET";
export const CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV =
  "CLOUD_STORAGE_IMAGE_RESULTS_BUCKET";

export type ImageFunctionConfig = {
  client: CloudStorageClientConfig;
  buckets: {
    originals: string;
    catalog: string;
    results: string;
  };
};

const requiredBucket = (
  env: Record<string, string | undefined>,
  variable: string
): string => {
  const name = parseBucketName(variable, env[variable]);
  if (!name) {
    throw new CloudStorageConfigError(`${variable} is required`);
  }
  return name;
};

export const buildImageFunctionConfig = (
  env: Record<string, string | undefined> = process.env
): ImageFunctionConfig => {
  const buckets = {
    originals: requiredBucket(env, CLOUD_STORAGE_ORIGINALS_BUCKET_ENV),
    catalog: requiredBucket(env, CLOUD_STORAGE_CATALOG_BUCKET_ENV),
    results: requiredBucket(env, CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV),
  };
  if (new Set(Object.values(buckets)).size !== 3) {
    throw new CloudStorageConfigError(
      `${CLOUD_STORAGE_ORIGINALS_BUCKET_ENV}, ${CLOUD_STORAGE_CATALOG_BUCKET_ENV} and ` +
        `${CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV} must name three different buckets`
    );
  }
  return { client: buildCloudStorageClientConfig(env), buckets };
};
