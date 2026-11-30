import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Storage, type File } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * Cloud Storage adapter (CMPE 48A task I1, reused by I3, I4 and I5).
 *
 * The environment is the only input:
 *
 * | Variable                         | Use                                                                 |
 * | -------------------------------- | ------------------------------------------------------------------- |
 * | `CLOUD_STORAGE_EMULATOR_HOST`    | `host:port` of a local emulator, such as fake-gcs-server. Unset: Cloud Storage. |
 * | `CLOUD_STORAGE_ORIGINALS_BUCKET` | Private bucket of the product image originals. Unset: no merchant image uploads. |
 *
 * No key file and no project ID are configured. Without an emulator, the
 * client uses Application Default Credentials, for example the workload
 * identity of the API pod, and resolves the project from them. With an
 * emulator, the client sends no credentials.
 *
 * The client also reads `STORAGE_EMULATOR_HOST` by itself, but it then
 * sends JSON API requests to that address without the `/storage/v1` path.
 * While a bucket is configured, the configuration rejects that variable, so
 * that one setting controls the endpoint.
 */

export const CLOUD_STORAGE_EMULATOR_HOST_ENV = "CLOUD_STORAGE_EMULATOR_HOST";
export const CLOUD_STORAGE_ORIGINALS_BUCKET_ENV =
  "CLOUD_STORAGE_ORIGINALS_BUCKET";
const CLIENT_EMULATOR_HOST_ENV = "STORAGE_EMULATOR_HOST";

/**
 * The emulator ignores the project. The client needs one, or it asks
 * Application Default Credentials for it before each first request.
 */
export const EMULATOR_PROJECT_ID = "local-emulator";

/** The deadline of one Cloud Storage request. */
export const CLOUD_STORAGE_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The client sends each request once. Its automatic retry of a
 * single-request write never settles after the request times out or cannot
 * connect: the write promise stays open and the client throws an
 * `AbortError` in a loop. Without the retry, a failed request rejects, and
 * its caller decides what to do. The upload route leaves the upload row for
 * the worker, and the worker tries again in its next pass.
 */
const retryOptions = () => ({ autoRetry: false });

export type CloudStorageClientConfig = {
  /** Set when the client sends to an emulator. */
  emulatorHost?: string;
};

export type CloudStorageConfig = {
  client: CloudStorageClientConfig;
  buckets: {
    /** The private bucket of the product image originals. */
    originals?: string;
  };
};

// https://cloud.google.com/storage/docs/buckets#naming
const BUCKET_NAME = /^[a-z0-9][a-z0-9_.-]{1,61}[a-z0-9]$/;

const invalid = (message: string) =>
  new MedusaError(MedusaError.Types.INVALID_DATA, message);

const parseEmulatorHost = (value: string): string => {
  let url: URL;
  try {
    url = new URL(`http://${value}`);
  } catch {
    throw invalid(
      `${CLOUD_STORAGE_EMULATOR_HOST_ENV} must be host:port, for example 127.0.0.1:4443`
    );
  }
  if (
    !url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.username ||
    url.password ||
    `${url.host}` !== value.toLowerCase()
  ) {
    throw invalid(
      `${CLOUD_STORAGE_EMULATOR_HOST_ENV} must be host:port, for example 127.0.0.1:4443`
    );
  }
  return url.host;
};

const parseBucket = (variable: string, value: string | undefined) => {
  const name = value?.trim();
  if (!name) {
    return undefined;
  }
  if (!BUCKET_NAME.test(name) || name.includes("..")) {
    throw invalid(`${variable} must be a Cloud Storage bucket name`);
  }
  return name;
};

export function buildCloudStorageConfig(
  env: Record<string, string | undefined> = process.env
): CloudStorageConfig {
  const emulatorHost = env[CLOUD_STORAGE_EMULATOR_HOST_ENV]?.trim();
  const buckets = {
    originals: parseBucket(
      CLOUD_STORAGE_ORIGINALS_BUCKET_ENV,
      env[CLOUD_STORAGE_ORIGINALS_BUCKET_ENV]
    ),
  };
  if (
    Object.values(buckets).some(Boolean) &&
    env[CLIENT_EMULATOR_HOST_ENV]?.trim()
  ) {
    throw invalid(
      `Unset ${CLIENT_EMULATOR_HOST_ENV} and set ${CLOUD_STORAGE_EMULATOR_HOST_ENV} instead. ` +
        `The client sends JSON API requests to ${CLIENT_EMULATOR_HOST_ENV} without the /storage/v1 path.`
    );
  }
  return {
    client: emulatorHost
      ? { emulatorHost: parseEmulatorHost(emulatorHost) }
      : {},
    buckets,
  };
}

/**
 * A client for Cloud Storage, or for the emulator when the configuration
 * names one. No key file is read.
 */
export function createCloudStorageClient(
  config: CloudStorageClientConfig
): Storage {
  if (config.emulatorHost) {
    return new Storage({
      apiEndpoint: `http://${config.emulatorHost}`,
      projectId: EMULATOR_PROJECT_ID,
      authClient: new PassThroughClient(),
      timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
      retryOptions: retryOptions(),
    });
  }
  return new Storage({
    timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
    retryOptions: retryOptions(),
  });
}

/** One object generation in a bucket. */
export type StoredObject = {
  bucket: string;
  key: string;
  /** The object generation, a decimal int64 string. */
  generation: string;
  size: number;
  contentType: string;
  /** Custom metadata of the object. */
  metadata: Record<string, string>;
};

export type CreateObjectOptions = {
  contentType: string;
  /** Custom metadata, stored as `x-goog-meta-*` on the object. */
  metadata?: Record<string, string>;
};

const storedObject = (file: File): StoredObject => {
  const metadata = file.metadata;
  return {
    bucket: file.bucket.name,
    key: file.name,
    generation: String(metadata.generation),
    size: Number(metadata.size),
    contentType: String(metadata.contentType),
    metadata: Object.fromEntries(
      Object.entries(metadata.metadata ?? {}).map(([name, value]) => [
        name,
        String(value),
      ])
    ),
  };
};

const errorCode = (error: unknown) => (error as { code?: unknown })?.code;

const isNotFound = (error: unknown) => errorCode(error) === 404;

/**
 * Object operations on one bucket. Every write creates a new object and
 * never replaces an existing one.
 */
export class CloudStorageBucket {
  constructor(readonly storage: Storage, readonly name: string) {}

  /**
   * Writes `source` to the new object `key` in a single request and
   * resolves after the object exists.
   *
   * The `ifGenerationMatch: 0` precondition makes the write fail with HTTP
   * 412 when `key` exists. A single-request upload creates the object only
   * when the request completes, so an error from `source` leaves no object.
   * The installed client collects a single-request upload in memory before
   * it sends it, so the caller bounds `source`. A single-request upload also
   * writes no upload session file to the local disk.
   */
  async createObject(
    key: string,
    source: Readable,
    options: CreateObjectOptions
  ): Promise<StoredObject> {
    const file = this.storage.bucket(this.name).file(key);
    await pipeline(
      source,
      file.createWriteStream({
        resumable: false,
        contentType: options.contentType,
        metadata: { metadata: options.metadata ?? {} },
        preconditionOpts: { ifGenerationMatch: 0 },
      })
    );
    return storedObject(file);
  }

  /** The current generation of `key`, or undefined when no object exists. */
  async getObject(key: string): Promise<StoredObject | undefined> {
    const file = this.storage.bucket(this.name).file(key);
    try {
      await file.getMetadata();
    } catch (error) {
      if (isNotFound(error)) {
        return undefined;
      }
      throw error;
    }
    return storedObject(file);
  }

  /**
   * Deletes `generation` of `key`. Another generation of the same key stays.
   * Resolves without an error when `generation` is not the live generation:
   * HTTP 404 when no object exists, HTTP 412 when another generation exists.
   */
  async deleteObject(key: string, generation: string): Promise<void> {
    try {
      await this.storage
        .bucket(this.name)
        .file(key)
        .delete({ ifGenerationMatch: generation });
    } catch (error) {
      if (isNotFound(error) || errorCode(error) === 412) {
        return;
      }
      throw error;
    }
  }
}
