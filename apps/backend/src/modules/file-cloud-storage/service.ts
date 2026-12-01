import { Readable, type Writable } from "node:stream";
import type { File, Storage } from "@google-cloud/storage";
import type { FileTypes, Logger } from "@medusajs/framework/types";
import {
  AbstractFileProviderService,
  MedusaError,
} from "@medusajs/framework/utils";
import {
  cloudStorageObjectUrl,
  CloudStorageBucket,
  CLOUD_STORAGE_CATALOG_BUCKET_ENV,
  CLOUD_STORAGE_FILES_BUCKET_ENV,
  createCloudStorageClient,
  type CloudStorageConfig,
} from "../../utils/cloud-storage";
import {
  createFileKey,
  decodeFileContent,
  FileAccess,
  parseFileKey,
  resolveFileAccess,
} from "./keys";

/**
 * Cloud Storage provider of the Medusa File Module (CMPE 48A task I5).
 *
 * It replaces the default `file-local` provider for every File Module
 * operation, so no file reaches the disk of an API pod:
 *
 * - A public file, such as a stock Admin product image, goes to the public
 *   catalog bucket under `stock-uploads/`. Its URL is the public object URL,
 *   so the storefront and the Admin load it without the API.
 * - Any other file, such as a product import or export, goes to the private
 *   files bucket under `private-files/`. Only a signed URL from an
 *   authenticated Admin request, or the API itself, can read it.
 *
 * `keys.ts` describes the key layout. The client is the official
 * `@google-cloud/storage` client of `src/utils/cloud-storage.ts`, with
 * Application Default Credentials, or the emulator for local work and tests.
 */

type InjectedDependencies = {
  logger: Logger;
};

export type CloudStorageFileProviderOptions = {
  /** The output of `buildCloudStorageConfig`. */
  storage: CloudStorageConfig;
};

/** The lifetime of a signed download URL, as the S3 provider's default. */
export const SIGNED_DOWNLOAD_URL_TTL_SECONDS = 60 * 60;

/** The default lifetime of a signed upload URL. */
export const SIGNED_UPLOAD_URL_TTL_SECONDS = 15 * 60;

/** Stock upload keys are never reused, so a cache may keep them. */
const PUBLIC_CACHE_CONTROL = "public, max-age=31536000, immutable";
const PRIVATE_CACHE_CONTROL = "private, no-store";

const errorCode = (error: unknown) => (error as { code?: unknown })?.code;

const notFound = (key: string) =>
  new MedusaError(
    MedusaError.Types.NOT_FOUND,
    `File with key ${JSON.stringify(key)} not found`
  );

type Buckets = Record<FileAccess, string>;

class CloudStorageFileService extends AbstractFileProviderService {
  static identifier = "cloud-storage";

  protected readonly logger_: Logger;
  protected readonly config_: CloudStorageConfig;
  protected readonly buckets_?: Buckets;
  protected storage_?: Storage;

  static validateOptions(options: Record<string, unknown>) {
    const storage = (options as Partial<CloudStorageFileProviderOptions>)
      .storage;
    if (!storage?.client || !storage.buckets) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "The Cloud Storage file provider needs the storage option from buildCloudStorageConfig"
      );
    }
  }

  constructor(
    { logger }: InjectedDependencies,
    options: CloudStorageFileProviderOptions
  ) {
    super();
    this.logger_ = logger;
    this.config_ = options.storage;
    const { catalog, files } = options.storage.buckets;
    if (catalog && files) {
      this.buckets_ = {
        [FileAccess.PUBLIC]: catalog,
        [FileAccess.PRIVATE]: files,
      };
    } else {
      this.logger_.warn(
        `File uploads are off: set ${CLOUD_STORAGE_CATALOG_BUCKET_ENV} and ${CLOUD_STORAGE_FILES_BUCKET_ENV} to store File Module files in Cloud Storage.`
      );
    }
  }

  /** The bucket of `access`. Throws while the buckets are not configured. */
  protected bucketName(access: FileAccess): string {
    if (!this.buckets_) {
      throw new MedusaError(
        MedusaError.Types.UNEXPECTED_STATE,
        `File storage is not configured. Set ${CLOUD_STORAGE_CATALOG_BUCKET_ENV} and ${CLOUD_STORAGE_FILES_BUCKET_ENV}.`
      );
    }
    return this.buckets_[access];
  }

  protected storage(): Storage {
    this.storage_ ??= createCloudStorageClient(this.config_.client);
    return this.storage_;
  }

  protected file(key: string): File {
    return this.storage()
      .bucket(this.bucketName(parseFileKey(key)))
      .file(key);
  }

  /**
   * The URL that `createFiles` and `getUploadStream` return. A public file
   * has its public object URL. A private file has the object URL too, which
   * needs credentials. `getPresignedDownloadUrl` signs a readable URL.
   */
  protected fileUrl(key: string): string {
    return cloudStorageObjectUrl(
      this.config_.client,
      this.bucketName(parseFileKey(key)),
      key
    );
  }

  protected newKey(filename: string | undefined, access: FileAccess) {
    if (!filename) {
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        "No filename provided"
      );
    }
    // Fails before the key exists while the buckets are not configured.
    this.bucketName(access);
    return createFileKey(filename, access);
  }

  protected writeOptions(access: FileAccess, contentType: string | undefined) {
    const type = contentType || "application/octet-stream";
    return {
      contentType: type,
      metadata: {
        // A resumable upload reads the type from the object metadata.
        contentType: type,
        cacheControl:
          access === FileAccess.PUBLIC
            ? PUBLIC_CACHE_CONTROL
            : PRIVATE_CACHE_CONTROL,
      },
      // Create only: a write never replaces an existing object.
      preconditionOpts: { ifGenerationMatch: 0 },
    };
  }

  /**
   * Stores `file.content` in one request. The content is already in
   * memory, so the client collects no more than one copy of it.
   */
  async upload(
    file: FileTypes.ProviderUploadFileDTO
  ): Promise<FileTypes.ProviderFileResultDTO> {
    if (!file) {
      throw new MedusaError(MedusaError.Types.INVALID_DATA, "No file provided");
    }
    const access = resolveFileAccess(file.access);
    const key = this.newKey(file.filename, access);
    const content = decodeFileContent(file.content ?? "", file.mimeType);
    const bucket = new CloudStorageBucket(
      this.storage(),
      this.bucketName(access)
    );
    const options = this.writeOptions(access, file.mimeType);
    await bucket.createObject(key, Readable.from([content]), {
      contentType: options.contentType,
      cacheControl: options.metadata.cacheControl,
    });
    return { key, url: this.fileUrl(key) };
  }

  /**
   * A stream that writes a new object with a resumable upload. The upload
   * sends the content as it arrives, so an export of any size needs no
   * buffer and no local file. `promise` settles after Cloud Storage
   * confirms the object, or with the error of the upload.
   */
  async getUploadStream(fileData: FileTypes.ProviderUploadStreamDTO): Promise<{
    writeStream: Writable;
    promise: Promise<FileTypes.ProviderFileResultDTO>;
    url: string;
    fileKey: string;
  }> {
    const access = resolveFileAccess(fileData.access);
    const key = this.newKey(fileData.filename, access);
    const url = this.fileUrl(key);
    const writeStream = this.file(key).createWriteStream({
      resumable: true,
      ...this.writeOptions(access, fileData.mimeType),
    });
    const promise = new Promise<FileTypes.ProviderFileResultDTO>(
      (resolve, reject) => {
        writeStream.once("finish", () => resolve({ key, url }));
        writeStream.once("error", reject);
      }
    );
    return { writeStream, promise, url, fileKey: key };
  }

  /** Deletes each file. A file that does not exist is already deleted. */
  async delete(
    files:
      | FileTypes.ProviderDeleteFileDTO
      | FileTypes.ProviderDeleteFileDTO[]
  ): Promise<void> {
    const list = Array.isArray(files) ? files : [files];
    // Check every key before the first delete.
    const targets = list.map(({ fileKey }) => this.file(fileKey));
    await Promise.all(
      targets.map((target) => target.delete({ ignoreNotFound: true }))
    );
  }

  /** The current generation of `key`, or `NOT_FOUND`. */
  protected async existing(key: string): Promise<File> {
    const target = this.file(key);
    try {
      await target.getMetadata();
    } catch (error) {
      if (errorCode(error) === 404) {
        throw notFound(key);
      }
      throw error;
    }
    return target;
  }

  /**
   * A readable URL of the file. A public file has its public object URL. A
   * private file has a V4 signed URL that expires after one hour and makes
   * the browser save the file.
   */
  async getPresignedDownloadUrl(
    fileData: FileTypes.ProviderGetFileDTO
  ): Promise<string> {
    const target = await this.existing(fileData.fileKey);
    if (parseFileKey(fileData.fileKey) === FileAccess.PUBLIC) {
      return this.fileUrl(fileData.fileKey);
    }
    const name = fileData.fileKey.split("/").pop();
    const [url] = await target.getSignedUrl({
      version: "v4",
      action: "read",
      expires: Date.now() + SIGNED_DOWNLOAD_URL_TTL_SECONDS * 1000,
      responseDisposition: `attachment; filename="${name}"`,
    });
    return url;
  }

  /**
   * A V4 signed URL that lets the Admin browser `PUT` a new file directly
   * into Cloud Storage, as the Admin product import does. The file goes to
   * the bucket of `access`, and Medusa's upload route makes `private` the
   * default. The browser sends the bytes without the API, so the bucket
   * needs a CORS rule for the Admin origin.
   */
  async getPresignedUploadUrl(
    fileData: FileTypes.ProviderGetPresignedUploadUrlDTO
  ): Promise<FileTypes.ProviderFileResultDTO> {
    const access = resolveFileAccess(fileData?.access);
    const key = this.newKey(fileData?.filename, access);
    const ttl = fileData.expiresIn ?? SIGNED_UPLOAD_URL_TTL_SECONDS;
    const [url] = await this.file(key).getSignedUrl({
      version: "v4",
      action: "write",
      expires: Date.now() + ttl * 1000,
    });
    return { key, url };
  }

  /**
   * A stream of the file content. The provider checks that the file exists
   * first, so a missing file rejects here instead of failing the stream
   * after the caller has piped it. The stream reads the generation that the
   * check found.
   */
  async getDownloadStream(
    fileData: FileTypes.ProviderGetFileDTO
  ): Promise<Readable> {
    const key = fileData.fileKey;
    const { metadata } = await this.existing(key);
    return this.storage()
      .bucket(this.bucketName(parseFileKey(key)))
      .file(key, { generation: metadata.generation })
      .createReadStream();
  }

  async getAsBuffer(fileData: FileTypes.ProviderGetFileDTO): Promise<Buffer> {
    const target = this.file(fileData.fileKey);
    try {
      const [content] = await target.download();
      return content;
    } catch (error) {
      if (errorCode(error) === 404) {
        throw notFound(fileData.fileKey);
      }
      throw error;
    }
  }
}

export default CloudStorageFileService;
