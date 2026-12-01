import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Storage, type File } from "@google-cloud/storage";
import {
  GoogleAuth,
  PassThroughClient,
  type CredentialBody,
} from "google-auth-library";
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
 * | `CLOUD_STORAGE_CATALOG_BUCKET`   | Public catalog bucket. The File Module writes stock Admin uploads to it (I5). |
 * | `CLOUD_STORAGE_FILES_BUCKET`     | Private bucket of the other File Module files, such as product imports and exports (I5). |
 * | `CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET` | Private bucket of the quote documents (Q2, Q3). Unset: no document downloads. |
 * | `CLOUD_STORAGE_IMAGE_RESULTS_BUCKET` | Private bucket of the image processing results (I3, I4). Unset: the worker publishes no processed image. |
 *
 * Set the catalog bucket and the files bucket together. Unset, every File
 * Module operation fails, and no file reaches the local disk. Every set
 * bucket must have a different name: a stock upload in the originals bucket
 * would start an image job, and a private file in the catalog bucket would
 * be public.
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
export const CLOUD_STORAGE_CATALOG_BUCKET_ENV = "CLOUD_STORAGE_CATALOG_BUCKET";
export const CLOUD_STORAGE_FILES_BUCKET_ENV = "CLOUD_STORAGE_FILES_BUCKET";
export const CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET_ENV =
  "CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET";
export const CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV =
  "CLOUD_STORAGE_IMAGE_RESULTS_BUCKET";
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
    /** The public catalog bucket. Set together with `files`. */
    catalog?: string;
    /** The private bucket of the other File Module files. */
    files?: string;
    /** The private bucket of the quote documents. */
    quoteDocuments?: string;
    /** The private bucket of the image processing results. */
    imageResults?: string;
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
    catalog: parseBucket(
      CLOUD_STORAGE_CATALOG_BUCKET_ENV,
      env[CLOUD_STORAGE_CATALOG_BUCKET_ENV]
    ),
    files: parseBucket(
      CLOUD_STORAGE_FILES_BUCKET_ENV,
      env[CLOUD_STORAGE_FILES_BUCKET_ENV]
    ),
    quoteDocuments: parseBucket(
      CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET_ENV,
      env[CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET_ENV]
    ),
    imageResults: parseBucket(
      CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV,
      env[CLOUD_STORAGE_IMAGE_RESULTS_BUCKET_ENV]
    ),
  };
  if (Boolean(buckets.catalog) !== Boolean(buckets.files)) {
    throw invalid(
      `Set ${CLOUD_STORAGE_CATALOG_BUCKET_ENV} and ${CLOUD_STORAGE_FILES_BUCKET_ENV} together. ` +
        "The File Module needs both buckets."
    );
  }
  const named = Object.entries(buckets).filter(
    (entry): entry is [string, string] => Boolean(entry[1])
  );
  for (const [index, [role, name]] of named.entries()) {
    const other = named.slice(index + 1).find(([, value]) => value === name);
    if (other) {
      throw invalid(
        `The ${role} and ${other[0]} buckets must be different buckets, but both are ${name}`
      );
    }
  }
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

/** The service account that the emulator client names in signed URLs. */
export const EMULATOR_SIGNER_EMAIL = `file-provider@${EMULATOR_PROJECT_ID}.iam.gserviceaccount.com`;

/**
 * The credentials of the emulator client. Requests carry no credentials, as
 * with `PassThroughClient`. A signed URL needs an account and a signature,
 * and the emulator checks neither, so this client signs every URL with the
 * same placeholder. No key exists.
 */
class EmulatorAuth extends GoogleAuth {
  constructor() {
    super({ authClient: new PassThroughClient(), projectId: EMULATOR_PROJECT_ID });
  }

  getCredentials(): Promise<CredentialBody>;
  getCredentials(
    callback: (err: Error | null, credentials?: CredentialBody) => void
  ): void;
  getCredentials(
    callback?: (err: Error | null, credentials?: CredentialBody) => void
  ): Promise<CredentialBody> | void {
    const credentials = { client_email: EMULATOR_SIGNER_EMAIL };
    if (callback) {
      callback(null, credentials);
      return;
    }
    return Promise.resolve(credentials);
  }

  async sign(): Promise<string> {
    return Buffer.from("emulator-signature").toString("base64");
  }
}

/**
 * A client for Cloud Storage, or for the emulator when the configuration
 * names one. No key file is read.
 *
 * Without an emulator, a signed URL is signed by the account of Application
 * Default Credentials. On GKE with workload identity, the client sends the
 * IAM Credentials `signBlob` request, so that account needs the
 * `iam.serviceAccounts.signBlob` permission on itself.
 */
export function createCloudStorageClient(
  config: CloudStorageClientConfig
): Storage {
  if (config.emulatorHost) {
    return new Storage({
      apiEndpoint: `http://${config.emulatorHost}`,
      projectId: EMULATOR_PROJECT_ID,
      authClient: new EmulatorAuth(),
      timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
      retryOptions: retryOptions(),
    });
  }
  return new Storage({
    timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
    retryOptions: retryOptions(),
  });
}

/**
 * The path-style URL of an object: `https://storage.googleapis.com/<bucket>/<key>`,
 * or the same path on the emulator. Anybody can read the URL of an object
 * in a public bucket. The URL of an object in a private bucket needs
 * credentials.
 */
export function cloudStorageObjectUrl(
  client: CloudStorageClientConfig,
  bucket: string,
  key: string
): string {
  const origin = client.emulatorHost
    ? `http://${client.emulatorHost}`
    : "https://storage.googleapis.com";
  const path = key.split("/").map(encodeURIComponent).join("/");
  return `${origin}/${bucket}/${path}`;
}

/** One object generation in a bucket. */
export type StoredObject = {
  bucket: string;
  key: string;
  /** The object generation, a decimal int64 string. */
  generation: string;
  size: number;
  contentType: string;
  /** The base64 MD5 digest of the content, when Cloud Storage names one. */
  md5Hash?: string;
  /** Custom metadata of the object. */
  metadata: Record<string, string>;
};

export type CreateObjectOptions = {
  contentType: string;
  cacheControl?: string;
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
    ...(typeof metadata.md5Hash === "string" && { md5Hash: metadata.md5Hash }),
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

/** The generation that a read names does not exist. */
export class ObjectNotFoundError extends Error {
  constructor(bucket: string, key: string, generation: string) {
    super(`gs://${bucket}/${key}#${generation} does not exist`);
    this.name = "ObjectNotFoundError";
  }
}

/** The content of an object exceeds the bound of the read. */
export class ObjectTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`the object is larger than ${maxBytes} bytes`);
    this.name = "ObjectTooLargeError";
  }
}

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
        metadata: {
          ...(options.cacheControl && { cacheControl: options.cacheControl }),
          metadata: options.metadata ?? {},
        },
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
   * The content of generation `generation` of `key`. A read names the
   * generation, so it never returns the content of a later write. Throws
   * `ObjectNotFoundError` when that generation does not exist and
   * `ObjectTooLargeError` as soon as the content exceeds `maxBytes`.
   */
  async readObject(
    key: string,
    generation: string,
    maxBytes: number
  ): Promise<Buffer> {
    const stream = this.storage
      .bucket(this.name)
      .file(key, { generation })
      .createReadStream();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for await (const chunk of stream) {
        bytes += (chunk as Buffer).length;
        if (bytes > maxBytes) {
          stream.destroy();
          throw new ObjectTooLargeError(maxBytes);
        }
        chunks.push(chunk as Buffer);
      }
    } catch (error) {
      if (isNotFound(error)) {
        throw new ObjectNotFoundError(this.name, key, generation);
      }
      throw error;
    }
    return Buffer.concat(chunks);
  }
}
