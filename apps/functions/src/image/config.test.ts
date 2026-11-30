import { describe, expect, it } from "vitest";
import { configCases } from "../../test/images.ts";
import {
  buildCloudStorageClientConfig,
  CloudStorageConfigError,
  parseBucketName,
} from "../shared/cloud-storage.ts";
import { buildImageFunctionConfig } from "./config.ts";

const buckets = {
  CLOUD_STORAGE_ORIGINALS_BUCKET: "b2b-product-originals",
  CLOUD_STORAGE_CATALOG_BUCKET: "b2b-product-catalog",
  CLOUD_STORAGE_IMAGE_RESULTS_BUCKET: "b2b-product-image-results",
};

describe("the shared Cloud Storage configuration cases", () => {
  it.each(configCases.emulator_host.accepted)("accepts the emulator host $input", ({ input, host }) => {
    expect(buildCloudStorageClientConfig({ CLOUD_STORAGE_EMULATOR_HOST: input })).toEqual({
      emulatorHost: host,
    });
  });

  it.each(configCases.emulator_host.rejected)("rejects the emulator host %s", (value) => {
    expect(() => buildCloudStorageClientConfig({ CLOUD_STORAGE_EMULATOR_HOST: value })).toThrow(
      configCases.emulator_host.message
    );
  });

  it.each(configCases.bucket.accepted)("accepts the bucket $input", ({ input, name }) => {
    expect(parseBucketName("CLOUD_STORAGE_CATALOG_BUCKET", input)).toBe(name);
  });

  it.each(configCases.bucket.rejected)("rejects the bucket %s", (value) => {
    expect(() => parseBucketName("CLOUD_STORAGE_CATALOG_BUCKET", value)).toThrow(
      `CLOUD_STORAGE_CATALOG_BUCKET ${configCases.bucket.message_suffix}`
    );
  });

  it("refuses the emulator variable of the client", () => {
    const { name, value, message } = configCases.client_emulator_variable;
    expect(() => buildCloudStorageClientConfig({ [name]: value })).toThrow(message);
  });
});

describe("buildImageFunctionConfig", () => {
  it("reads the three buckets and the emulator", () => {
    expect(
      buildImageFunctionConfig({ ...buckets, CLOUD_STORAGE_EMULATOR_HOST: "127.0.0.1:4443" })
    ).toEqual({
      client: { emulatorHost: "127.0.0.1:4443" },
      buckets: {
        originals: "b2b-product-originals",
        catalog: "b2b-product-catalog",
        results: "b2b-product-image-results",
      },
    });
  });

  it("uses Application Default Credentials without an emulator", () => {
    expect(buildImageFunctionConfig(buckets).client).toEqual({});
  });

  it.each(Object.keys(buckets))("requires %s", (variable) => {
    expect(() => buildImageFunctionConfig({ ...buckets, [variable]: " " })).toThrow(
      new CloudStorageConfigError(`${variable} is required`)
    );
  });

  it("requires three different buckets, so a derivative starts no job and a result is not public", () => {
    expect(() =>
      buildImageFunctionConfig({
        ...buckets,
        CLOUD_STORAGE_CATALOG_BUCKET: buckets.CLOUD_STORAGE_ORIGINALS_BUCKET,
      })
    ).toThrow("must name three different buckets");
    expect(() =>
      buildImageFunctionConfig({
        ...buckets,
        CLOUD_STORAGE_IMAGE_RESULTS_BUCKET: buckets.CLOUD_STORAGE_CATALOG_BUCKET,
      })
    ).toThrow("must name three different buckets");
  });
});
