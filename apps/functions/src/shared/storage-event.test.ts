import { describe, expect, it } from "vitest";
import { decodeStorageCloudEvent, STORAGE_OBJECT_FINALIZED } from "./storage-event.ts";

const event = (data: Record<string, unknown> = {}, fields: Record<string, unknown> = {}) => ({
  specversion: "1.0",
  id: "8212341795283120",
  source: "//storage.googleapis.com/projects/_/buckets/b2b-product-originals",
  type: STORAGE_OBJECT_FINALIZED,
  time: "2026-11-30T14:04:14.885Z",
  data: {
    bucket: "b2b-product-originals",
    name: "products/prod_1/uploads/imgup_1.jpg",
    generation: "1796047454885990",
    size: "691",
    contentType: "image/jpeg",
    metadata: { upload_id: "imgup_1", product_id: "prod_1", other: 7 },
    ...data,
  },
  ...fields,
});

describe("decodeStorageCloudEvent", () => {
  it("decodes the object resource of a finalized event", () => {
    expect(decodeStorageCloudEvent(event())).toEqual({
      ok: true,
      event: {
        eventId: "8212341795283120",
        time: new Date("2026-11-30T14:04:14.885Z"),
        bucket: "b2b-product-originals",
        key: "products/prod_1/uploads/imgup_1.jpg",
        generation: "1796047454885990",
        size: 691,
        contentType: "image/jpeg",
        // Only string values: the JSON API stores custom metadata as strings.
        metadata: { upload_id: "imgup_1", product_id: "prod_1" },
      },
    });
  });

  it("accepts numeric generation and size values", () => {
    const decoded = decodeStorageCloudEvent(event({ generation: 17, size: 0 }));
    expect(decoded).toMatchObject({ ok: true, event: { generation: "17", size: 0 } });
  });

  it("drops an unsafe event ID and an invalid time", () => {
    const decoded = decodeStorageCloudEvent(event({}, { id: "a b\nc", time: "yesterday" }));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) {
      expect(decoded.event.eventId).toBeUndefined();
      expect(decoded.event.time).toBeUndefined();
    }
  });

  it.each([
    ["no object", null, "MALFORMED_EVENT"],
    ["another event type", { ...event(), type: "google.cloud.storage.object.v1.deleted" }, "UNSUPPORTED_EVENT_TYPE"],
    ["no data", { ...event(), data: "x" }, "MALFORMED_EVENT"],
    ["an invalid bucket", event({ bucket: "Bad Bucket" }), "MALFORMED_EVENT"],
    ["no name", event({ name: "" }), "MALFORMED_EVENT"],
    ["a name above 1,024 bytes", event({ name: "é".repeat(513) }), "MALFORMED_EVENT"],
    ["generation 0", event({ generation: "0" }), "MALFORMED_EVENT"],
    ["a signed generation", event({ generation: "-5" }), "MALFORMED_EVENT"],
    ["no size", event({ size: undefined }), "MALFORMED_EVENT"],
    ["a fractional size", event({ size: "1.5" }), "MALFORMED_EVENT"],
  ])("rejects %s", (_name, input, code) => {
    expect(decodeStorageCloudEvent(input)).toMatchObject({ ok: false, code });
  });

  it("keeps the event ID of a rejected event", () => {
    expect(decodeStorageCloudEvent(event({ size: "x" }))).toMatchObject({
      ok: false,
      eventId: "8212341795283120",
    });
  });
});
