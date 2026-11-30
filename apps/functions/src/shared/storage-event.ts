/**
 * Decoding of the CloudEvent that a Cloud Storage trigger delivers (CMPE 48A
 * task I3).
 *
 * An Eventarc trigger on `google.cloud.storage.object.v1.finalized` sends one
 * event when a new object generation exists in the bucket: a new object, or
 * a new generation of an existing name. A metadata change sends another
 * event type. The event data is the object resource of the JSON API
 * (`StorageObjectData`), with the generation, the size and the custom
 * metadata. The Functions Framework passes the parsed CloudEvent to the
 * function.
 */

export const STORAGE_OBJECT_FINALIZED = "google.cloud.storage.object.v1.finalized";

/** The finalized object generation of one event. */
export type StorageObjectEvent = {
  /** The CloudEvent ID, when it is a plain ID. */
  eventId?: string;
  /** The event time: when the generation was finalized. */
  time?: Date;
  bucket: string;
  /** The object name. */
  key: string;
  /** The object generation, a decimal int64 string. */
  generation: string;
  /** The object size in bytes. */
  size: number;
  contentType?: string;
  /** Custom metadata of the object. */
  metadata: Record<string, string>;
};

export type StorageEventDecodeResult =
  | { ok: true; event: StorageObjectEvent }
  | { ok: false; code: string; detail: string; eventId?: string };

const SAFE_EVENT_ID = /^[A-Za-z0-9_.:-]{1,128}$/;
// https://cloud.google.com/storage/docs/buckets#naming, without dots that
// need a domain check. A trigger bucket matches it.
const BUCKET_NAME = /^[a-z0-9][a-z0-9_.-]{1,61}[a-z0-9]$/;
// A positive decimal int64 without a sign or leading zeros.
const GENERATION = /^[1-9][0-9]{0,18}$/;
const SIZE = /^(0|[1-9][0-9]{0,15})$/;
/** Cloud Storage limits an object name to 1,024 bytes of UTF-8. */
const MAX_KEY_BYTES = 1024;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const stringMetadata = (value: unknown): Record<string, string> =>
  isObject(value)
    ? Object.fromEntries(
        Object.entries(value).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string"
        )
      )
    : {};

const asText = (value: unknown): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return undefined;
};

/**
 * Decode one `google.cloud.storage.object.v1.finalized` CloudEvent. The
 * result holds only the checked fields of the object resource.
 */
export const decodeStorageCloudEvent = (
  cloudEvent: unknown
): StorageEventDecodeResult => {
  const rawId = isObject(cloudEvent) ? cloudEvent.id : undefined;
  const eventId =
    typeof rawId === "string" && SAFE_EVENT_ID.test(rawId) ? rawId : undefined;
  const fail = (code: string, detail: string): StorageEventDecodeResult => ({
    ok: false,
    code,
    detail,
    ...(eventId ? { eventId } : {}),
  });
  if (!isObject(cloudEvent)) {
    return fail("MALFORMED_EVENT", "the event is not a CloudEvent");
  }
  if (cloudEvent.type !== STORAGE_OBJECT_FINALIZED) {
    return fail(
      "UNSUPPORTED_EVENT_TYPE",
      `the event type is not ${STORAGE_OBJECT_FINALIZED}`
    );
  }
  const data = cloudEvent.data;
  if (!isObject(data)) {
    return fail("MALFORMED_EVENT", "the event has no object resource");
  }
  const bucket = data.bucket;
  if (typeof bucket !== "string" || !BUCKET_NAME.test(bucket)) {
    return fail("MALFORMED_EVENT", "the event names no valid bucket");
  }
  const key = data.name;
  if (
    typeof key !== "string" ||
    !key ||
    Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES
  ) {
    return fail("MALFORMED_EVENT", "the event names no valid object");
  }
  const generation = asText(data.generation);
  if (!generation || !GENERATION.test(generation)) {
    return fail("MALFORMED_EVENT", "the event has no valid object generation");
  }
  const size = asText(data.size);
  if (size === undefined || !SIZE.test(size) || !Number.isSafeInteger(Number(size))) {
    return fail("MALFORMED_EVENT", "the event has no valid object size");
  }
  const time =
    typeof cloudEvent.time === "string" ? new Date(cloudEvent.time) : undefined;
  return {
    ok: true,
    event: {
      ...(eventId ? { eventId } : {}),
      ...(time && !Number.isNaN(time.getTime()) ? { time } : {}),
      bucket,
      key,
      generation,
      size: Number(size),
      ...(typeof data.contentType === "string"
        ? { contentType: data.contentType }
        : {}),
      metadata: stringMetadata(data.metadata),
    },
  };
};
