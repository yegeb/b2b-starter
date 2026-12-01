import { generateEntityId, MedusaError } from "@medusajs/framework/utils";

/**
 * Object keys of the Cloud Storage file provider (CMPE 48A task I5).
 *
 * The File Module identifies a file only by its key, so the key also selects
 * the bucket:
 *
 * | Access    | Bucket          | Key                                   |
 * | --------- | --------------- | ------------------------------------- |
 * | `public`  | Public catalog  | `stock-uploads/<file id>/<file name>` |
 * | `private` | Private files   | `private-files/<file id>/<file name>` |
 *
 * The image function writes catalog derivatives under `products/`, so a
 * stock upload never shares a key with a derivative. The originals trigger
 * watches only the originals bucket, so a stock upload starts no image job.
 *
 * The file ID is new for each file, so two uploads with the same file name
 * get different keys, and no write replaces an object.
 */

export const FileAccess = {
  PUBLIC: "public",
  PRIVATE: "private",
} as const;

export type FileAccess = (typeof FileAccess)[keyof typeof FileAccess];

export const STOCK_UPLOAD_PREFIX = "stock-uploads";
export const PRIVATE_FILE_PREFIX = "private-files";

const PREFIXES: Record<FileAccess, string> = {
  [FileAccess.PUBLIC]: STOCK_UPLOAD_PREFIX,
  [FileAccess.PRIVATE]: PRIVATE_FILE_PREFIX,
};

/** The longest file name in a key. Longer names keep their end. */
export const MAX_FILE_NAME_LENGTH = 100;

const FILE_ID_PREFIX = "file";
const FILE_ID = /^file_[0-9A-HJKMNP-TV-Z]{26}$/;
const FILE_NAME = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * The access of a File Module request. Medusa leaves `access` empty for
 * product exports and import chunks, and those files are private. Only an
 * explicit `public` makes a public file.
 */
export const resolveFileAccess = (access: string | undefined): FileAccess =>
  access === FileAccess.PUBLIC ? FileAccess.PUBLIC : FileAccess.PRIVATE;

/**
 * The last path segment of `filename` with only letters, digits, `.`, `_`
 * and `-`. Each run of other characters becomes one `-`. A name with no
 * such character, or only dots, becomes `file`. A long name keeps its last
 * characters, so the extension stays.
 */
export const safeFileName = (filename: string): string => {
  const base = filename.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFKD")
    // Drops the accents that NFKD separates, so "ü" becomes "u".
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned || /^\.+$/.test(cleaned)) {
    return "file";
  }
  return cleaned.slice(-MAX_FILE_NAME_LENGTH).replace(/^-+/, "") || "file";
};

/** A new object key for a file with the given name and access. */
export const createFileKey = (filename: string, access: FileAccess): string =>
  [
    PREFIXES[access],
    generateEntityId(undefined, FILE_ID_PREFIX),
    safeFileName(filename),
  ].join("/");

/** The error of a key that names no file of this provider. */
export const fileNotFound = (key: string) =>
  new MedusaError(
    MedusaError.Types.NOT_FOUND,
    `File with key ${JSON.stringify(key)} not found`
  );

/**
 * The access of a key that `createFileKey` made. Any other key, such as a
 * catalog derivative, an original or a path with `..`, is not a file of this
 * provider and gets `NOT_FOUND`, so the File Module cannot read or delete it.
 */
export const parseFileKey = (key: string): FileAccess => {
  const parts = key.split("/");
  const access = (Object.keys(PREFIXES) as FileAccess[]).find(
    (candidate) => PREFIXES[candidate] === parts[0]
  );
  if (
    parts.length !== 3 ||
    !access ||
    !FILE_ID.test(parts[1]) ||
    !FILE_NAME.test(parts[2]) ||
    /^\.+$/.test(parts[2])
  ) {
    throw fileNotFound(key);
  }
  return access;
};

/**
 * The bytes of the `content` string of a File Module upload, decoded as the
 * installed `file-local` provider does. Medusa sends base64. Other callers
 * may send UTF-8 text for a text type, or a binary string otherwise.
 */
export const decodeFileContent = (
  content: string,
  mimeType: string | undefined
): Buffer => {
  const base64 = Buffer.from(content, "base64");
  if (base64.toString("base64") === content) {
    return base64;
  }
  const text =
    mimeType?.startsWith("text/") ||
    mimeType?.includes("csv") ||
    mimeType?.includes("json") ||
    mimeType?.includes("xml");
  return Buffer.from(content, text ? "utf8" : "binary");
};
