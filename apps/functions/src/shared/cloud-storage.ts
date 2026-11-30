import { Storage, type File } from "@google-cloud/storage";
import { PassThroughClient } from "google-auth-library";

/**
 * Cloud Storage access of the functions (CMPE 48A task I3).
 *
 * This module applies the client policy of the API adapter in
 * `apps/backend/src/utils/cloud-storage.ts` (task I1) to the functions:
 *
 * - `CLOUD_STORAGE_EMULATOR_HOST` names a local emulator as `host:port`.
 *   Without it the client uses Application Default Credentials, for example
 *   the runtime service account of the function. No key file is read.
 * - `STORAGE_EMULATOR_HOST` is refused, because the client then sends JSON
 *   API requests without the `/storage/v1` path.
 * - The client sends each request once, without its automatic retry, and
 *   stops it after 60 s. The retry of a single-request write never settles
 *   after a timeout or a refused connection ([#155]). A failed request
 *   rejects, and the function asks the trigger for a redelivery.
 * - Every write creates a new object with the `ifGenerationMatch: 0`
 *   precondition and never replaces an existing one.
 *
 * The functions are deployed without the Medusa framework of the API, so
 * they keep this framework-free copy, as `contract.ts` and `redact.ts` do.
 * Both test suites check the variable rules with
 * `fixtures/cloud-storage/v1/config-cases.json`, so the two copies agree.
 *
 * [#155]: https://github.com/yegeb/b2b-starter/issues/155
 */

export const CLOUD_STORAGE_EMULATOR_HOST_ENV = "CLOUD_STORAGE_EMULATOR_HOST";
const CLIENT_EMULATOR_HOST_ENV = "STORAGE_EMULATOR_HOST";

/** The emulator ignores the project, but the client needs one. */
export const EMULATOR_PROJECT_ID = "local-emulator";

/** The deadline of one Cloud Storage request, as in the API adapter. */
export const CLOUD_STORAGE_REQUEST_TIMEOUT_MS = 60_000;

/** A configuration value that cannot start a client. */
export class CloudStorageConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudStorageConfigError";
  }
}

export type CloudStorageClientConfig = {
  /** Set when the client sends to an emulator. */
  emulatorHost?: string;
};

// https://cloud.google.com/storage/docs/buckets#naming
const BUCKET_NAME = /^[a-z0-9][a-z0-9_.-]{1,61}[a-z0-9]$/;

/** `host:port` of an emulator. Throws for any other form. */
export const parseEmulatorHost = (value: string): string => {
  const message = `${CLOUD_STORAGE_EMULATOR_HOST_ENV} must be host:port, for example 127.0.0.1:4443`;
  let url: URL;
  try {
    url = new URL(`http://${value}`);
  } catch {
    throw new CloudStorageConfigError(message);
  }
  if (
    !url.port ||
    url.pathname !== "/" ||
    url.search ||
    url.username ||
    url.password ||
    url.host !== value.toLowerCase()
  ) {
    throw new CloudStorageConfigError(message);
  }
  return url.host;
};

/** A trimmed bucket name, or undefined when `value` is empty. */
export const parseBucketName = (
  variable: string,
  value: string | undefined
): string | undefined => {
  const name = value?.trim();
  if (!name) {
    return undefined;
  }
  if (!BUCKET_NAME.test(name) || name.includes("..")) {
    throw new CloudStorageConfigError(
      `${variable} must be a Cloud Storage bucket name`
    );
  }
  return name;
};

/**
 * The client settings of the environment. A function calls it only when it
 * uses Cloud Storage, so `STORAGE_EMULATOR_HOST` is always refused here.
 */
export const buildCloudStorageClientConfig = (
  env: Record<string, string | undefined> = process.env
): CloudStorageClientConfig => {
  if (env[CLIENT_EMULATOR_HOST_ENV]?.trim()) {
    throw new CloudStorageConfigError(
      `Unset ${CLIENT_EMULATOR_HOST_ENV} and set ${CLOUD_STORAGE_EMULATOR_HOST_ENV} instead. ` +
        `The client sends JSON API requests to ${CLIENT_EMULATOR_HOST_ENV} without the /storage/v1 path.`
    );
  }
  const emulatorHost = env[CLOUD_STORAGE_EMULATOR_HOST_ENV]?.trim();
  return emulatorHost ? { emulatorHost: parseEmulatorHost(emulatorHost) } : {};
};

/** A client for Cloud Storage, or for the emulator that the config names. */
export const createCloudStorageClient = (
  config: CloudStorageClientConfig
): Storage => {
  const retryOptions = { autoRetry: false };
  if (config.emulatorHost) {
    return new Storage({
      apiEndpoint: `http://${config.emulatorHost}`,
      projectId: EMULATOR_PROJECT_ID,
      authClient: new PassThroughClient(),
      timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS,
      retryOptions,
    });
  }
  return new Storage({ timeout: CLOUD_STORAGE_REQUEST_TIMEOUT_MS, retryOptions });
};

/** One object generation in a bucket. */
export type StoredObject = {
  bucket: string;
  key: string;
  /** The object generation, a decimal int64 string. */
  generation: string;
  size: number;
  contentType: string;
  /** The base64 MD5 digest of the content. */
  md5Hash: string;
  /** Custom metadata of the object. */
  metadata: Record<string, string>;
};

export type CreateObjectOptions = {
  contentType: string;
  cacheControl?: string;
  /** Custom metadata, stored as `x-goog-meta-*` on the object. */
  metadata?: Record<string, string>;
};

/** The object exists, so a create-only write did not happen. */
export class ObjectExistsError extends Error {
  readonly bucket: string;
  readonly key: string;

  constructor(bucket: string, key: string) {
    super(`gs://${bucket}/${key} already exists`);
    this.name = "ObjectExistsError";
    this.bucket = bucket;
    this.key = key;
  }
}

/** The object generation does not exist or no longer exists. */
export class ObjectNotFoundError extends Error {
  constructor(bucket: string, key: string, generation: string) {
    super(`gs://${bucket}/${key}#${generation} does not exist`);
    this.name = "ObjectNotFoundError";
  }
}

/** The object is larger than the caller reads. */
export class ObjectTooLargeError extends Error {
  readonly maxBytes: number;

  constructor(maxBytes: number) {
    super(`the object is larger than ${maxBytes} bytes`);
    this.name = "ObjectTooLargeError";
    this.maxBytes = maxBytes;
  }
}

/**
 * The object operations that the functions use. `CloudStorageBucket`
 * implements them on Cloud Storage. Tests can pass another implementation.
 */
export interface ObjectStore {
  readonly name: string;
  /**
   * Creates `key` in one request and resolves after the object exists.
   * Throws `ObjectExistsError` when `key` exists.
   */
  createObject(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): Promise<StoredObject>;
  /** The current generation of `key`, or undefined when no object exists. */
  getObject(key: string): Promise<StoredObject | undefined>;
  /**
   * The content of one generation of `key`. Throws `ObjectNotFoundError`
   * when that generation does not exist and `ObjectTooLargeError` as soon
   * as the content exceeds `maxBytes`.
   */
  readObject(key: string, generation: string, maxBytes: number): Promise<Buffer>;
}

const storedObject = (file: File): StoredObject => {
  const metadata = file.metadata;
  return {
    bucket: file.bucket.name,
    key: file.name,
    generation: String(metadata.generation),
    size: Number(metadata.size),
    contentType: String(metadata.contentType),
    md5Hash: String(metadata.md5Hash ?? ""),
    metadata: Object.fromEntries(
      Object.entries(metadata.metadata ?? {}).map(([name, value]) => [
        name,
        String(value),
      ])
    ),
  };
};

const statusOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Object operations on one bucket. */
export class CloudStorageBucket implements ObjectStore {
  readonly storage: Storage;
  readonly name: string;

  constructor(storage: Storage, name: string) {
    this.storage = storage;
    this.name = name;
  }

  async createObject(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): Promise<StoredObject> {
    const file = this.storage.bucket(this.name).file(key);
    try {
      await file.save(data, {
        resumable: false,
        contentType: options.contentType,
        metadata: {
          ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}),
          metadata: options.metadata ?? {},
        },
        preconditionOpts: { ifGenerationMatch: 0 },
      });
    } catch (error) {
      if (statusOf(error) === 412) {
        throw new ObjectExistsError(this.name, key);
      }
      throw error;
    }
    return storedObject(file);
  }

  async getObject(key: string): Promise<StoredObject | undefined> {
    const file = this.storage.bucket(this.name).file(key);
    try {
      await file.getMetadata();
    } catch (error) {
      if (statusOf(error) === 404) {
        return undefined;
      }
      throw error;
    }
    return storedObject(file);
  }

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
      if (statusOf(error) === 404) {
        throw new ObjectNotFoundError(this.name, key, generation);
      }
      throw error;
    }
    return Buffer.concat(chunks);
  }
}

// Transitional Q2 operations, replaced by the `ObjectStore` operations in a
// later commit of this branch.

export const cloudStorageClientConfig = buildCloudStorageClientConfig;

export const requiredBucketName = (
  variable: string,
  env: Record<string, string | undefined> = process.env
): string => {
  const name = parseBucketName(variable, env[variable]);
  if (!name) {
    throw new CloudStorageConfigError(`${variable} is required`);
  }
  return name;
};
/** One object generation. */
export type ObjectInfo = {
  key: string;
  /** The object generation, a decimal int64 string. */
  generation: string;
  size: number;
  contentType: string;
  /** Custom metadata of the object. */
  metadata: Record<string, string>;
};

export type WriteObjectOptions = {
  contentType: string;
  /** Custom metadata, stored as `x-goog-meta-*` on the object. */
  metadata?: Record<string, string>;
  /**
   * The write succeeds only while the live generation of the object is this
   * value. `"0"` means that no live object exists.
   */
  ifGenerationMatch: string;
};

/**
 * Conditional object operations on one bucket. Every write names the
 * generation that it replaces, so two writers never overwrite each other
 * without noticing.
 */
export interface ObjectBucket {
  /**
   * Writes `data` in one request. Returns the new generation, or undefined
   * when the precondition failed (HTTP 412).
   */
  write(
    key: string,
    data: Buffer,
    options: WriteObjectOptions
  ): Promise<ObjectInfo | undefined>;
  /** The live generation of `key`, or undefined when no object exists. */
  stat(key: string): Promise<ObjectInfo | undefined>;
  /**
   * The live generation of `key` with its bytes, or undefined when no
   * object exists. The bytes belong to the returned generation.
   */
  read(key: string): Promise<{ info: ObjectInfo; data: Buffer } | undefined>;
}

const statusCodeOf = (error: unknown) => Number((error as { code?: unknown })?.code);

const objectInfo = (file: File): ObjectInfo => {
  const metadata = file.metadata;
  return {
    key: file.name,
    generation: String(metadata.generation),
    size: Number(metadata.size),
    contentType: String(metadata.contentType ?? ""),
    metadata: Object.fromEntries(
      Object.entries(metadata.metadata ?? {}).flatMap(([name, value]) =>
        value === null || value === undefined ? [] : [[name, String(value)]]
      )
    ),
  };
};

/** An `ObjectBucket` on Cloud Storage or its emulator. */
export class CloudStorageObjectBucket implements ObjectBucket {
  readonly storage: Storage;
  readonly name: string;

  constructor(storage: Storage, name: string) {
    this.storage = storage;
    this.name = name;
  }

  async write(
    key: string,
    data: Buffer,
    options: WriteObjectOptions
  ): Promise<ObjectInfo | undefined> {
    const file = this.storage.bucket(this.name).file(key);
    try {
      await file.save(data, {
        resumable: false,
        contentType: options.contentType,
        metadata: { metadata: options.metadata ?? {} },
        preconditionOpts: { ifGenerationMatch: options.ifGenerationMatch },
      });
    } catch (error) {
      if (statusCodeOf(error) === 412) return undefined;
      throw error;
    }
    return objectInfo(file);
  }

  async stat(key: string): Promise<ObjectInfo | undefined> {
    const file = this.storage.bucket(this.name).file(key);
    try {
      await file.getMetadata();
    } catch (error) {
      if (statusCodeOf(error) === 404) return undefined;
      throw error;
    }
    return objectInfo(file);
  }

  async read(key: string): Promise<{ info: ObjectInfo; data: Buffer } | undefined> {
    // Without object versioning, a replaced generation is gone, so a
    // download of it fails with 404. Read the new generation then.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const info = await this.stat(key);
      if (!info) return undefined;
      try {
        const [data] = await this.storage
          .bucket(this.name)
          .file(key, { generation: info.generation })
          .download();
        return { info, data };
      } catch (error) {
        if (statusCodeOf(error) !== 404) throw error;
      }
    }
    throw Object.assign(
      new Error(`the object ${key} changed during each of 3 reads`),
      { code: "OBJECT_CHANGING" }
    );
  }
}

/**
 * One process only. A test adapter with the same generation rules as Cloud
 * Storage: each write gets a new, larger generation.
 */
export class InMemoryObjectBucket implements ObjectBucket {
  private readonly objects = new Map<string, { info: ObjectInfo; data: Buffer }>();
  private nextGeneration = 1_000;

  async write(
    key: string,
    data: Buffer,
    options: WriteObjectOptions
  ): Promise<ObjectInfo | undefined> {
    const current = this.objects.get(key)?.info.generation ?? "0";
    if (current !== options.ifGenerationMatch) return undefined;
    const info: ObjectInfo = {
      key,
      generation: String((this.nextGeneration += 1)),
      size: data.length,
      contentType: options.contentType,
      metadata: { ...(options.metadata ?? {}) },
    };
    this.objects.set(key, { info, data: Buffer.from(data) });
    return { ...info, metadata: { ...info.metadata } };
  }

  async stat(key: string): Promise<ObjectInfo | undefined> {
    const entry = this.objects.get(key);
    return entry ? { ...entry.info, metadata: { ...entry.info.metadata } } : undefined;
  }

  async read(key: string): Promise<{ info: ObjectInfo; data: Buffer } | undefined> {
    const entry = this.objects.get(key);
    return entry
      ? { info: { ...entry.info, metadata: { ...entry.info.metadata } }, data: Buffer.from(entry.data) }
      : undefined;
  }

  /** Test access: replace or remove an object without a precondition. */
  put(key: string, data: Buffer, contentType: string, metadata: Record<string, string> = {}) {
    this.objects.set(key, {
      info: {
        key,
        generation: String((this.nextGeneration += 1)),
        size: data.length,
        contentType,
        metadata: { ...metadata },
      },
      data: Buffer.from(data),
    });
  }

  remove(key: string) {
    this.objects.delete(key);
  }

  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}
