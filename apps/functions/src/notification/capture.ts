import { createHash } from "node:crypto";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  CloudStorageConfigError,
  createCloudStorageClient,
  ObjectExistsError,
  ObjectTooLargeError,
  parseBucketName,
  readCurrentObject,
  type ObjectStore,
  type StoredObject,
} from "../shared/cloud-storage.ts";
import { ObjectRejectionStore } from "../shared/object-rejections.ts";
import type { RecipientRole } from "../shared/contract.ts";
import { PermanentEventError } from "../shared/trigger.ts";
import {
  DestinationMode,
  type DeliveryResult,
  type DestinationPolicy,
  type EmailAdapter,
  type OutgoingEmail,
} from "./email.ts";

/**
 * The capture transport and the delivery receipts of the notification
 * function (CMPE 48A task N2).
 *
 * The team selected option (b) of the e-mail delivery decision on
 * 30 November 2026: a capture transport only, also in the deployed system.
 * The function sends no e-mail. It writes each rendered message and its
 * receipt to a private bucket, under one configurable prefix:
 *
 * | Object                                        | Content                                         |
 * | --------------------------------------------- | ----------------------------------------------- |
 * | `<prefix>/messages/<delivery_key>.json`       | The captured message, with the address and text |
 * | `<prefix>/receipts/<event_id>.json`           | The redacted receipt: references and digests    |
 * | `<prefix>/rejections/notification/<id>.json`  | One record for each terminal outcome            |
 *
 * Both writes are create-once (`ifGenerationMatch: 0`), so they are the
 * duplicate guard across function instances. A delivery that finds the
 * object of its key accepts it when the stored content is equal to its own,
 * and otherwise fails terminally with `CAPTURE_CONFLICT` or
 * `RECEIPT_CONFLICT`. The captured message holds no time, so every attempt
 * of one message writes the same bytes.
 *
 * The bucket must deny public access. Only the function writes these
 * objects. The function reads Cloud Storage with Application Default
 * Credentials, or the emulator that `CLOUD_STORAGE_EMULATOR_HOST` names.
 */

export const NOTIFICATIONS_BUCKET_ENV = "CLOUD_STORAGE_NOTIFICATIONS_BUCKET";
export const CAPTURE_PREFIX_ENV = "NOTIFICATION_CAPTURE_PREFIX";
export const DESTINATION_MODE_ENV = "NOTIFICATION_DESTINATION_MODE";
export const TEST_DESTINATION_ENV = "NOTIFICATION_TEST_DESTINATION";

export const DEFAULT_CAPTURE_PREFIX = "notifications";
/** A reserved `.test` domain (RFC 2606), so no real inbox can receive it. */
export const DEFAULT_TEST_DESTINATION = "delivered@notifications.test";

export const CAPTURE_TRANSPORT = "capture";
export const CAPTURE_VERSION = 1;
export const RECEIPT_VERSION = 1;
const JSON_CONTENT_TYPE = "application/json";
/** Larger than any message that a 128 KiB envelope can render. */
export const MAX_CAPTURED_BYTES = 256 * 1024;
export const MAX_RECEIPT_BYTES = 64 * 1024;

const PREFIX = /^[a-z0-9][a-z0-9_-]*(\/[a-z0-9][a-z0-9_-]*)*$/;
const MAX_PREFIX_LENGTH = 200;
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A notification setting that cannot start the function. */
export class NotificationConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotificationConfigError";
  }
}

/** The captured message object, version 1. */
export type CapturedMessage = {
  version: typeof CAPTURE_VERSION;
  transport: typeof CAPTURE_TRANSPORT;
  delivery_key: string;
  event_id: string;
  business_event_id: string;
  kind: string;
  template: { type: string; version: number };
  destination_mode: string;
  /** The address that would receive the message. */
  to: string;
  /** The logical recipient that the worker resolved. */
  intended_recipient: { id: string; role: RecipientRole; email: string };
  subject: string;
  text: string;
};

/** The redacted delivery receipt, version 1. It holds no address or text. */
export type DeliveryReceipt = {
  version: typeof RECEIPT_VERSION;
  state: "accepted";
  delivery_key: string;
  event_id: string;
  business_event_id: string;
  kind: string;
  template: { type: string; version: number };
  /** The opaque recipient ID and the logical role, without the address. */
  recipient: { id: string; role: RecipientRole };
  destination_mode: string;
  transport: string;
  transport_message_id: string;
  /** SHA-256 of the address, the subject and the text of the message. */
  content_sha256: string;
  accepted_at: string;
};

const sha256 = (data: string | Buffer) =>
  createHash("sha256").update(data).digest("hex");

/** The digest that the receipt keeps of one message. */
export const contentDigest = (email: Pick<OutgoingEmail, "to" | "subject" | "text">) =>
  sha256(JSON.stringify([email.to, email.subject, email.text]));

/** `prefix` without slashes at its ends. Throws for any other form. */
export const parseCapturePrefix = (value: string | undefined): string => {
  const prefix = (value ?? "").trim().replace(/^\/+|\/+$/g, "") || DEFAULT_CAPTURE_PREFIX;
  if (prefix.length > MAX_PREFIX_LENGTH || !PREFIX.test(prefix)) {
    throw new NotificationConfigError(
      `${CAPTURE_PREFIX_ENV} must be lower-case path segments, for example ${DEFAULT_CAPTURE_PREFIX}`
    );
  }
  return prefix;
};

/** The destination policy of the environment. Test mode is the default. */
export const parseDestinationPolicy = (
  env: Record<string, string | undefined>
): DestinationPolicy => {
  const mode = env[DESTINATION_MODE_ENV]?.trim() || DestinationMode.TEST;
  if (mode === DestinationMode.RECIPIENT) {
    return { mode };
  }
  if (mode !== DestinationMode.TEST) {
    throw new NotificationConfigError(
      `${DESTINATION_MODE_ENV} must be ${DestinationMode.TEST} or ${DestinationMode.RECIPIENT}`
    );
  }
  const testDestination = env[TEST_DESTINATION_ENV]?.trim() || DEFAULT_TEST_DESTINATION;
  if (testDestination.length > 254 || !ADDRESS.test(testDestination)) {
    throw new NotificationConfigError(`${TEST_DESTINATION_ENV} must be an e-mail address`);
  }
  return { mode, testDestination };
};

const retryable = (code: string, message: string) =>
  Object.assign(new Error(message), { code });

/**
 * Creates `key` once. When the object exists, it returns that object if its
 * bytes are equal to `data`, and undefined otherwise.
 */
const createOnce = async (
  bucket: ObjectStore,
  key: string,
  data: Buffer,
  maxBytes: number,
  metadata: Record<string, string>
): Promise<{ object: StoredObject; existing?: Buffer } | undefined> => {
  try {
    return {
      object: await bucket.createObject(key, data, {
        contentType: JSON_CONTENT_TYPE,
        metadata,
      }),
    };
  } catch (error) {
    if (!(error instanceof ObjectExistsError)) throw error;
  }
  let stored: Awaited<ReturnType<typeof readCurrentObject>>;
  try {
    stored = await readCurrentObject(bucket, key, maxBytes);
  } catch (error) {
    if (error instanceof ObjectTooLargeError) return undefined;
    throw error;
  }
  if (!stored) {
    // Only an operator removes these objects. Try the delivery again.
    throw retryable("OBJECT_REMOVED", "the object was removed after the create found it");
  }
  return { object: stored.object, existing: stored.data };
};

/**
 * The capture transport: it stores each message as one object and sends
 * nothing.
 */
export class CaptureTransport implements EmailAdapter {
  readonly transport = CAPTURE_TRANSPORT;
  readonly bucket: ObjectStore;
  readonly prefix: string;

  constructor(bucket: ObjectStore, prefix: string = DEFAULT_CAPTURE_PREFIX) {
    this.bucket = bucket;
    this.prefix = parseCapturePrefix(prefix);
  }

  messageKey(deliveryKey: string) {
    return `${this.prefix}/messages/${deliveryKey}.json`;
  }

  async send(email: OutgoingEmail): Promise<DeliveryResult> {
    const message: CapturedMessage = {
      version: CAPTURE_VERSION,
      transport: CAPTURE_TRANSPORT,
      delivery_key: email.deliveryKey,
      event_id: email.references.event_id,
      business_event_id: email.references.business_event_id,
      kind: email.references.kind,
      template: email.references.template,
      destination_mode: email.destinationMode,
      to: email.to,
      intended_recipient: {
        id: email.intendedRecipient.id,
        role: email.intendedRecipient.role,
        email: email.intendedRecipient.email,
      },
      subject: email.subject,
      text: email.text,
    };
    const data = Buffer.from(JSON.stringify(message), "utf8");
    const key = this.messageKey(email.deliveryKey);
    const stored = await createOnce(this.bucket, key, data, MAX_CAPTURED_BYTES, {
      event_id: email.references.event_id,
      message_sha256: sha256(data),
    });
    if (!stored || (stored.existing && !stored.existing.equals(data))) {
      throw new PermanentEventError(
        "CAPTURE_CONFLICT",
        "a captured message with other content exists for the delivery key"
      );
    }
    return {
      transport: CAPTURE_TRANSPORT,
      transportMessageId: `${key}#${stored.object.generation}`,
    };
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const conflict = (): never => {
  throw new PermanentEventError(
    "RECEIPT_CONFLICT",
    "a receipt with another delivery key or content exists for the event"
  );
};

/** The redacted receipt of each delivered message, one object per event. */
export class DeliveryReceiptStore {
  readonly bucket: ObjectStore;
  readonly prefix: string;

  constructor(bucket: ObjectStore, prefix: string = DEFAULT_CAPTURE_PREFIX) {
    this.bucket = bucket;
    this.prefix = parseCapturePrefix(prefix);
  }

  receiptKey(eventId: string) {
    return `${this.prefix}/receipts/${eventId}.json`;
  }

  /**
   * Stores `receipt` once and returns the stored receipt. A receipt that
   * exists for the event is kept when it names the same delivery key and
   * content digest. Otherwise the call fails with `RECEIPT_CONFLICT`.
   */
  async record(
    receipt: DeliveryReceipt
  ): Promise<{ key: string; receipt: DeliveryReceipt; generation: string }> {
    const key = this.receiptKey(receipt.event_id);
    const data = Buffer.from(JSON.stringify(receipt), "utf8");
    const stored = await createOnce(this.bucket, key, data, MAX_RECEIPT_BYTES, {
      event_id: receipt.event_id,
    });
    if (!stored?.existing) {
      return stored
        ? { key, receipt, generation: stored.object.generation }
        : conflict();
    }
    let existing: unknown;
    try {
      existing = JSON.parse(stored.existing.toString("utf8"));
    } catch {
      return conflict();
    }
    if (
      !isRecord(existing) ||
      existing.version !== RECEIPT_VERSION ||
      existing.delivery_key !== receipt.delivery_key ||
      existing.content_sha256 !== receipt.content_sha256
    ) {
      return conflict();
    }
    return {
      key,
      receipt: existing as DeliveryReceipt,
      generation: stored.object.generation,
    };
  }
}

export type NotificationStores = {
  transport: CaptureTransport;
  receipts: DeliveryReceiptStore;
  rejections: ObjectRejectionStore;
  destination: DestinationPolicy;
};

/** The stores of `bucket` under `prefix`. */
export const notificationStores = (
  bucket: ObjectStore,
  options: { prefix?: string; destination?: DestinationPolicy } = {}
): NotificationStores => {
  const prefix = parseCapturePrefix(options.prefix);
  return {
    transport: new CaptureTransport(bucket, prefix),
    receipts: new DeliveryReceiptStore(bucket, prefix),
    rejections: new ObjectRejectionStore(bucket, `${prefix}/`),
    destination: options.destination ?? parseDestinationPolicy({}),
  };
};

/** The stores from the environment. Throws for a missing or invalid setting. */
export const notificationStoresFromEnvironment = (
  env: Record<string, string | undefined> = process.env
): NotificationStores => {
  const client = buildCloudStorageClientConfig(env);
  const bucket = parseBucketName(NOTIFICATIONS_BUCKET_ENV, env[NOTIFICATIONS_BUCKET_ENV]);
  if (!bucket) {
    throw new CloudStorageConfigError(`${NOTIFICATIONS_BUCKET_ENV} is required`);
  }
  return notificationStores(
    new CloudStorageBucket(createCloudStorageClient(client), bucket),
    {
      prefix: parseCapturePrefix(env[CAPTURE_PREFIX_ENV]),
      destination: parseDestinationPolicy(env),
    }
  );
};
