import { randomBytes } from "node:crypto";
import { MedusaError } from "@medusajs/framework/utils";
import {
  buildCloudStorageConfig,
  CLOUD_STORAGE_EMULATOR_HOST_ENV,
  CloudStorageBucket,
  createCloudStorageClient,
  type StoredObject,
} from "../../src/utils/cloud-storage";

/**
 * Cloud Storage emulator fixtures for the upload tests (CMPE 48A task I1).
 *
 * The tests send only to a local emulator, such as fake-gcs-server. Each
 * run creates its own bucket, so runs that share one emulator do not see
 * each other's objects.
 */

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** The emulator `host:port`. Throws unless it is a loopback address. */
export const requireLocalStorageEmulator = (): string => {
  const { emulatorHost } = buildCloudStorageConfig(process.env).client;
  if (!emulatorHost) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `The upload tests need ${CLOUD_STORAGE_EMULATOR_HOST_ENV} to point at a local Cloud Storage emulator`
    );
  }
  const hostname = emulatorHost.replace(/:\d+$/, "");
  if (!LOOPBACK_HOSTS.includes(hostname)) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `${CLOUD_STORAGE_EMULATOR_HOST_ENV} must be a loopback address, not ${hostname}`
    );
  }
  return emulatorHost;
};

export type EmulatorBucket = {
  name: string;
  bucket: CloudStorageBucket;
  /** Every object of the bucket with its live generation, sorted by key. */
  listObjects(): Promise<StoredObject[]>;
  download(key: string): Promise<Buffer>;
};

/** A bucket name for one run: `<prefix>-<random>`. */
export const emulatorBucketName = (prefix: string) =>
  `${prefix}-${randomBytes(4).toString("hex")}`;

/** Creates the empty bucket `name` on the emulator. */
export async function createEmulatorBucket(
  name: string
): Promise<EmulatorBucket> {
  const emulatorHost = requireLocalStorageEmulator();
  const storage = createCloudStorageClient({ emulatorHost });
  await storage.createBucket(name);
  const bucket = new CloudStorageBucket(storage, name);
  return {
    name,
    bucket,
    async listObjects() {
      const [files] = await storage.bucket(name).getFiles();
      const objects = await Promise.all(
        files.map(async (file) => (await bucket.getObject(file.name))!)
      );
      return objects.sort((a, b) => a.key.localeCompare(b.key));
    },
    async download(key) {
      const [contents] = await storage.bucket(name).file(key).download();
      return contents;
    },
  };
}
