import {
  createFileKey,
  decodeFileContent,
  FileAccess,
  MAX_FILE_NAME_LENGTH,
  parseFileKey,
  resolveFileAccess,
  safeFileName,
} from "../../modules/file-cloud-storage/keys";
import CloudStorageFileService, {
  SIGNED_UPLOAD_URL_TTL_SECONDS,
} from "../../modules/file-cloud-storage/service";
import {
  buildCloudStorageConfig,
  cloudStorageObjectUrl,
  EMULATOR_SIGNER_EMAIL,
  type CloudStorageConfig,
} from "../cloud-storage";

/**
 * The Cloud Storage provider of the File Module (CMPE 48A task I5): key
 * layout, URLs and configuration. The emulator suite in
 * `integration-tests/http/file-storage` covers the requests.
 */

const FILE_ID = "file_[0-9A-HJKMNP-TV-Z]{26}";

const logger = () =>
  ({ warn: jest.fn(), info: jest.fn(), error: jest.fn() }) as any;

const provider = (storage: CloudStorageConfig, log = logger()) =>
  new CloudStorageFileService({ logger: log }, { storage });

const configured = buildCloudStorageConfig({
  CLOUD_STORAGE_EMULATOR_HOST: "127.0.0.1:4443",
  CLOUD_STORAGE_CATALOG_BUCKET: "b2b-catalog",
  CLOUD_STORAGE_FILES_BUCKET: "b2b-files",
});

describe("file keys", () => {
  it("puts a public file under the stock upload prefix and any other file under the private prefix", () => {
    expect(createFileKey("photo.png", FileAccess.PUBLIC)).toMatch(
      new RegExp(`^stock-uploads/${FILE_ID}/photo.png$`)
    );
    expect(createFileKey("export.csv", FileAccess.PRIVATE)).toMatch(
      new RegExp(`^private-files/${FILE_ID}/export.csv$`)
    );
  });

  it("makes a new key for each file with the same name", () => {
    const keys = new Set(
      Array.from({ length: 50 }, () => createFileKey("a.png", FileAccess.PUBLIC))
    );
    expect(keys.size).toBe(50);
  });

  it("treats only an explicit public access as public, as Medusa's exports and import chunks send none", () => {
    expect(resolveFileAccess("public")).toBe(FileAccess.PUBLIC);
    expect(resolveFileAccess("private")).toBe(FileAccess.PRIVATE);
    expect(resolveFileAccess(undefined)).toBe(FileAccess.PRIVATE);
    expect(resolveFileAccess("PUBLIC")).toBe(FileAccess.PRIVATE);
  });

  it.each([
    ["photo.png", "photo.png"],
    ["Front view (1).png", "Front-view-1-.png"],
    ["../../etc/passwd", "passwd"],
    ["C:\\Users\\me\\shot.jpg", "shot.jpg"],
    ["private-files/file_01M8R88CNRP9M2T0ZDNYE4GZVD/products.csv-1.json", "products.csv-1.json"],
    ["çağrı ürün.webp", "cagr-urun.webp"],
    ["..", "file"],
    ["", "file"],
    ["日本語", "file"],
    ["-a-", "a"],
  ])("makes the file name %j safe as %j", (input, expected) => {
    expect(safeFileName(input)).toBe(expected);
  });

  it("keeps the end of a long file name, so the extension stays", () => {
    const name = safeFileName(`${"a".repeat(300)}.png`);
    expect(name).toHaveLength(MAX_FILE_NAME_LENGTH);
    expect(name.endsWith(".png")).toBe(true);
  });

  it("reads the access of a key that it made", () => {
    expect(parseFileKey(createFileKey("a.png", FileAccess.PUBLIC))).toBe(
      FileAccess.PUBLIC
    );
    expect(parseFileKey(createFileKey("a.csv", FileAccess.PRIVATE))).toBe(
      FileAccess.PRIVATE
    );
  });

  it.each([
    "products/prod_1/uploads/imgup_1/1/320.webp",
    "products/prod_1/uploads/imgup_1.jpg",
    "stock-uploads/file_01M8R88CNRP9M2T0ZDNYE4GZVD",
    "stock-uploads/file_01M8R88CNRP9M2T0ZDNYE4GZVD/a/b.png",
    "stock-uploads/../products/prod_1/uploads/imgup_1.jpg",
    "stock-uploads/file_01M8R88CNRP9M2T0ZDNYE4GZVD/..",
    "stock-uploads/file_01m8r88cnrp9m2t0zdnye4gzvd/a.png",
    "stock-uploads/upload_01M8R88CNRP9M2T0ZDNYE4GZVD/a.png",
    "private-files/file_01M8R88CNRP9M2T0ZDNYE4GZVD/a b.csv",
    "/private-files/file_01M8R88CNRP9M2T0ZDNYE4GZVD/a.csv",
    "1727341955892-airpods.png",
    "",
  ])("refuses the key %j, which this provider did not make", (key) => {
    expect(() => parseFileKey(key)).toThrow(
      expect.objectContaining({ type: "not_found" })
    );
  });

  it("decodes base64 content, UTF-8 text and binary strings as file-local does", () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    expect(decodeFileContent(png.toString("base64"), "image/png")).toEqual(png);
    expect(decodeFileContent("ä,ö\n", "text/csv")).toEqual(
      Buffer.from("ä,ö\n", "utf8")
    );
    expect(decodeFileContent(png.toString("binary"), "image/png")).toEqual(png);
  });
});

describe("cloudStorageObjectUrl", () => {
  it("builds the public path-style URL of Cloud Storage with each key segment encoded", () => {
    expect(
      cloudStorageObjectUrl({}, "b2b-catalog", "stock-uploads/file_1/a b#?.png")
    ).toBe("https://storage.googleapis.com/b2b-catalog/stock-uploads/file_1/a%20b%23%3F.png");
  });

  it("uses the emulator origin when the configuration names one", () => {
    expect(
      cloudStorageObjectUrl(
        { emulatorHost: "127.0.0.1:4443" },
        "b2b-catalog",
        "stock-uploads/file_1/a.png"
      )
    ).toBe("http://127.0.0.1:4443/b2b-catalog/stock-uploads/file_1/a.png");
  });
});

describe("the File Module buckets in buildCloudStorageConfig", () => {
  it("reads the catalog and files buckets", () => {
    expect(configured.buckets).toEqual({
      originals: undefined,
      catalog: "b2b-catalog",
      files: "b2b-files",
    });
  });

  it.each([
    [{ CLOUD_STORAGE_CATALOG_BUCKET: "b2b-catalog" }],
    [{ CLOUD_STORAGE_FILES_BUCKET: "b2b-files" }],
  ])("refuses one File Module bucket without the other: %j", (env) => {
    expect(() => buildCloudStorageConfig(env)).toThrow(
      "Set CLOUD_STORAGE_CATALOG_BUCKET and CLOUD_STORAGE_FILES_BUCKET together"
    );
  });

  it.each([
    [
      "catalog and files",
      { CLOUD_STORAGE_CATALOG_BUCKET: "same", CLOUD_STORAGE_FILES_BUCKET: "same" },
      "The catalog and files buckets must be different buckets",
    ],
    [
      "originals and catalog",
      {
        CLOUD_STORAGE_ORIGINALS_BUCKET: "same",
        CLOUD_STORAGE_CATALOG_BUCKET: "same",
        CLOUD_STORAGE_FILES_BUCKET: "b2b-files",
      },
      "The originals and catalog buckets must be different buckets",
    ],
    [
      "originals and files",
      {
        CLOUD_STORAGE_ORIGINALS_BUCKET: "same",
        CLOUD_STORAGE_CATALOG_BUCKET: "b2b-catalog",
        CLOUD_STORAGE_FILES_BUCKET: "same",
      },
      "The originals and files buckets must be different buckets",
    ],
  ])("refuses the same name for the %s buckets", (_, env, message) => {
    expect(() => buildCloudStorageConfig(env)).toThrow(message);
  });

  it("checks the File Module bucket names", () => {
    expect(() =>
      buildCloudStorageConfig({
        CLOUD_STORAGE_CATALOG_BUCKET: "Bad_Bucket",
        CLOUD_STORAGE_FILES_BUCKET: "b2b-files",
      })
    ).toThrow("CLOUD_STORAGE_CATALOG_BUCKET must be a Cloud Storage bucket name");
  });

  it("refuses STORAGE_EMULATOR_HOST while a File Module bucket is set", () => {
    expect(() =>
      buildCloudStorageConfig({
        STORAGE_EMULATOR_HOST: "http://127.0.0.1:4443",
        CLOUD_STORAGE_CATALOG_BUCKET: "b2b-catalog",
        CLOUD_STORAGE_FILES_BUCKET: "b2b-files",
      })
    ).toThrow("Unset STORAGE_EMULATOR_HOST");
  });
});

describe("CloudStorageFileService", () => {
  it("refuses an option without the storage configuration", () => {
    expect(() => CloudStorageFileService.validateOptions({})).toThrow(
      "needs the storage option"
    );
  });

  it("writes nothing and fails each operation while the buckets are not set", async () => {
    const log = logger();
    const service = provider(buildCloudStorageConfig({}), log);
    expect(log.warn).toHaveBeenCalledWith(
      expect.stringContaining("File uploads are off")
    );
    const unconfigured = expect.objectContaining({
      type: "unexpected_state",
      message: expect.stringContaining("File storage is not configured"),
    });
    await expect(
      service.upload({ filename: "a.png", mimeType: "image/png", content: "", access: "public" })
    ).rejects.toEqual(unconfigured);
    await expect(
      service.getUploadStream({ filename: "a.csv", mimeType: "text/csv" })
    ).rejects.toEqual(unconfigured);
    await expect(
      service.getPresignedUploadUrl({ filename: "a.csv" })
    ).rejects.toEqual(unconfigured);
  });

  it("refuses an upload without a file name", async () => {
    await expect(
      provider(configured).upload({ filename: "", mimeType: "image/png", content: "" })
    ).rejects.toThrow("No filename provided");
  });

  it("refuses a key of another object before any request", async () => {
    const service = provider(configured);
    for (const call of [
      () => service.delete({ fileKey: "products/prod_1/uploads/imgup_1.jpg" }),
      () => service.getAsBuffer({ fileKey: "products/prod_1/uploads/imgup_1.jpg" }),
      () => service.getDownloadStream({ fileKey: "../static/a.png" }),
      () => service.getPresignedDownloadUrl({ fileKey: "stock-uploads/x" }),
    ]) {
      await expect(call()).rejects.toMatchObject({ type: "not_found" });
    }
  });

  it("signs a private upload URL for the files bucket with the default lifetime", async () => {
    const { key, url } = await provider(configured).getPresignedUploadUrl({
      filename: "01M8R88CNRP9M2T0ZDNYE4GZVD.csv",
      mimeType: "text/csv",
    });
    expect(key).toMatch(
      new RegExp(`^private-files/${FILE_ID}/01M8R88CNRP9M2T0ZDNYE4GZVD.csv$`)
    );
    const signed = new URL(url);
    expect(`${signed.origin}${signed.pathname}`).toBe(
      `http://127.0.0.1:4443/b2b-files/${key}`
    );
    expect(signed.searchParams.get("X-Goog-Expires")).toBe(
      String(SIGNED_UPLOAD_URL_TTL_SECONDS)
    );
    expect(signed.searchParams.get("X-Goog-Credential")).toMatch(
      new RegExp(`^${EMULATOR_SIGNER_EMAIL}/`)
    );
  });

  it("signs a public upload URL for the catalog bucket when the caller asks for public access", async () => {
    const { key, url } = await provider(configured).getPresignedUploadUrl({
      filename: "a.png",
      access: "public",
      expiresIn: 60,
    });
    expect(key).toMatch(new RegExp(`^stock-uploads/${FILE_ID}/a.png$`));
    expect(new URL(url).pathname).toBe(`/b2b-catalog/${key}`);
    expect(new URL(url).searchParams.get("X-Goog-Expires")).toBe("60");
  });
});
