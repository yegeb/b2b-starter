import type { Bucket } from "@google-cloud/storage";
import { MedusaError } from "@medusajs/framework/utils";
import {
  buildCloudStorageConfig,
  CLOUD_STORAGE_FILES_BUCKET_ENV,
  createCloudStorageClient,
} from "../../utils/cloud-storage";
import { FileAccess, fileNotFound, parseFileKey } from "./keys";

/**
 * Downloads of private File Module files (CMPE 48A task I5).
 *
 * The download URL of a private file, such as a product export, is the path
 * of the Admin route `GET /admin/file-downloads?key=<key>`. Medusa keeps that
 * URL in the export notification, so it must not expire. The `/admin` routes
 * accept only an authenticated Admin user. At each request, the route signs
 * a new V4 URL that is valid for a short time and redirects to it.
 */

export const PRIVATE_FILE_DOWNLOAD_ROUTE = "/admin/file-downloads";

/** The lifetime of a signed download URL. */
export const SIGNED_DOWNLOAD_URL_TTL_SECONDS = 5 * 60;

/** The download URL of the private file `key`, relative to the API. */
export const privateFileDownloadPath = (key: string): string =>
  `${PRIVATE_FILE_DOWNLOAD_ROUTE}?key=${encodeURIComponent(key)}`;

let filesBucket: Bucket | undefined;

/**
 * The private files bucket, from the same environment variables as
 * `medusa-config.ts`. The client starts at the first use.
 */
const privateFilesBucket = (): Bucket => {
  if (!filesBucket) {
    const config = buildCloudStorageConfig();
    if (!config.buckets.files) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `File storage is not configured. Set ${CLOUD_STORAGE_FILES_BUCKET_ENV}.`
      );
    }
    filesBucket = createCloudStorageClient(config.client).bucket(
      config.buckets.files
    );
  }
  return filesBucket;
};

/**
 * A new V4 signed URL of the private file `key` that expires after
 * `SIGNED_DOWNLOAD_URL_TTL_SECONDS` and makes the browser save the file.
 * A key outside the private prefix, or a file that does not exist, gets
 * `NOT_FOUND`.
 */
export async function signPrivateFileDownloadUrl(key: string): Promise<string> {
  if (parseFileKey(key) !== FileAccess.PRIVATE) {
    throw fileNotFound(key);
  }
  const file = privateFilesBucket().file(key);
  try {
    await file.getMetadata();
  } catch (error) {
    if ((error as { code?: unknown })?.code === 404) {
      throw fileNotFound(key);
    }
    throw error;
  }
  const [url] = await file.getSignedUrl({
    version: "v4",
    action: "read",
    expires: Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000,
    responseDisposition: `attachment; filename="${key.split("/").pop()}"`,
  });
  return url;
}
