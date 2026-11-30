import {
  buildCloudStorageConfig,
  createCloudStorageClient,
  EMULATOR_PROJECT_ID,
} from "../cloud-storage";

describe("buildCloudStorageConfig", () => {
  it("names no emulator and no bucket by default", () => {
    expect(buildCloudStorageConfig({})).toEqual({
      client: {},
      buckets: { originals: undefined },
    });
  });

  it("reads the emulator host and the originals bucket", () => {
    expect(
      buildCloudStorageConfig({
        CLOUD_STORAGE_EMULATOR_HOST: " 127.0.0.1:4443 ",
        CLOUD_STORAGE_ORIGINALS_BUCKET: " b2b-product-originals ",
      })
    ).toEqual({
      client: { emulatorHost: "127.0.0.1:4443" },
      buckets: { originals: "b2b-product-originals" },
    });
  });

  it("accepts a host name and an IPv6 loopback address", () => {
    expect(
      buildCloudStorageConfig({ CLOUD_STORAGE_EMULATOR_HOST: "fake-gcs:4443" })
        .client
    ).toEqual({ emulatorHost: "fake-gcs:4443" });
    expect(
      buildCloudStorageConfig({ CLOUD_STORAGE_EMULATOR_HOST: "[::1]:4443" })
        .client
    ).toEqual({ emulatorHost: "[::1]:4443" });
  });

  it.each([
    "127.0.0.1",
    "http://127.0.0.1:4443",
    "127.0.0.1:4443/storage/v1",
    "user:secret@127.0.0.1:4443",
    "127.0.0.1:port",
  ])("rejects the emulator host %s", (value) => {
    expect(() =>
      buildCloudStorageConfig({ CLOUD_STORAGE_EMULATOR_HOST: value })
    ).toThrow("CLOUD_STORAGE_EMULATOR_HOST must be host:port");
  });

  it.each([
    "ab",
    "Uppercase-Bucket",
    "-starts-with-dash",
    "ends-with-dash-",
    "two..dots",
    "has/slash",
    "a".repeat(64),
  ])("rejects the bucket name %s", (value) => {
    expect(() =>
      buildCloudStorageConfig({ CLOUD_STORAGE_ORIGINALS_BUCKET: value })
    ).toThrow(
      "CLOUD_STORAGE_ORIGINALS_BUCKET must be a Cloud Storage bucket name"
    );
  });

  it("rejects STORAGE_EMULATOR_HOST with a bucket, because the client reads it with another URL form", () => {
    expect(() =>
      buildCloudStorageConfig({
        STORAGE_EMULATOR_HOST: "http://127.0.0.1:4443",
        CLOUD_STORAGE_EMULATOR_HOST: "127.0.0.1:4443",
        CLOUD_STORAGE_ORIGINALS_BUCKET: "b2b-product-originals",
      })
    ).toThrow(
      "Unset STORAGE_EMULATOR_HOST and set CLOUD_STORAGE_EMULATOR_HOST instead"
    );
  });

  it("ignores STORAGE_EMULATOR_HOST without a bucket, because no client starts", () => {
    expect(
      buildCloudStorageConfig({
        STORAGE_EMULATOR_HOST: "http://127.0.0.1:4443",
      })
    ).toEqual({ client: {}, buckets: { originals: undefined } });
  });
});

describe("createCloudStorageClient", () => {
  it("sends to the emulator JSON API with a fixed project and no credentials", async () => {
    const storage = createCloudStorageClient({
      emulatorHost: "127.0.0.1:4443",
    });
    expect(storage.apiEndpoint).toBe("http://127.0.0.1:4443");
    expect(storage.baseUrl).toBe("http://127.0.0.1:4443/storage/v1");
    expect(storage.projectId).toBe(EMULATOR_PROJECT_ID);
    const headers =
      await storage.storageTransport.authClient.getRequestHeaders();
    expect(headers.has("authorization")).toBe(false);
  });

  it("uses the Cloud Storage endpoint and the credentials' project without an emulator", () => {
    const storage = createCloudStorageClient({});
    expect(storage.apiEndpoint).toBe("https://storage.googleapis.com");
    expect(storage.projectId).toBeUndefined();
  });
});
