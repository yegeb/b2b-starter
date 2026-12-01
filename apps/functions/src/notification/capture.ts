import { createHash } from "node:crypto";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  CloudStorageConfigError,
  createCloudStorageClient,
  ObjectChangedError,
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
  PermanentSendError,
  type DeliveryResult,
  type DestinationPolicy,
  type EmailAdapter,
  type OutgoingEmail,
} from "./email.ts";

/**
 * The capture transport and the delivery receipts of the notification
 * function (CMPE 48A tasks N2 and N3).
 *
 * The team selected option (b) of the e-mail delivery decision on
 * 30 November 2026: a capture transport only, also in the deployed system.
 * The function sends no e-mail. It writes each rendered message and its
 * receipt to a private bucket, under one configurable prefix:
 *
 * | Object                                        | Content                                         |
 * | --------------------------------------------- | ----------------------------------------------- |
 * | `<prefix>/messages/<send_key>.json`           | The captured message, with the address and text |
 * | `<prefix>/receipts/<send_key>.json`           | The redacted receipt: state, references, digest |
 * | `<prefix>/rejections/notification/<id>.json`  | One record for each terminal outcome            |
 *
 * The message write is create-once (`ifGenerationMatch: 0`), so it is the
 * transport's record of each send key across function instances. A send
 * that finds the message of its key accepts it when the stored content is
 * equal to its own, and otherwise fails terminally with `CAPTURE_CONFLICT`.
 * The captured message holds no time, so every attempt of one message
 * writes the same bytes. The capture keeps each key for as long as the
 * object exists, which is longer than the 24-hour window of a provider.
 *
 * The capture refuses each message to `BOUNCE_TEST_DESTINATION` with the
 * permanent error `RECIPIENT_REJECTED`, as a provider refuses its bounce
 * test address.
 *
 * The receipt starts as an intent before the first send and changes only
 * with a generation precondition (`delivery.ts`).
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

/** The capture refuses each message to this address, as a provider bounces it. */
export const BOUNCE_TEST_DESTINATION = "bounced@notifications.test";

export const CAPTURE_TRANSPORT = "capture";
export const CAPTURE_VERSION = 1;
export const RECEIPT_VERSION = 2;
/** The receipt keeps its first event and the latest events up to this count. */
export const MAX_TIMELINE_EVENTS = 64;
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

/** The states of a delivery receipt. */
export const ReceiptState = {
  /** An attempt sent or is about to send, and its outcome is not recorded. */
  SENDING: "sending",
  /** The transport accepted the message. Terminal. */
  ACCEPTED: "accepted",
  /** The transport refused the message. Terminal. */
  FAILED: "failed",
} as const;

export type ReceiptState = (typeof ReceiptState)[keyof typeof ReceiptState];

/** One step of the receipt timeline. */
export type ReceiptEvent =
  | { at: string; event: "attempt"; attempt: number }
  | { at: string; event: "accepted" }
  | { at: string; event: "failed"; code: string }
  | { at: string; event: "reconciled"; result: "accepted" | "not_found" };

/** The redacted delivery receipt, version 2. It holds no address or text. */
export type DeliveryReceipt = {
  version: typeof RECEIPT_VERSION;
  state: ReceiptState;
  /** The send key, which the transport gets as its idempotency key. */
  delivery_key: string;
  event_id: string;
  business_event_id: string;
  kind: string;
  template: { type: string; version: number };
  /** The opaque recipient ID and the logical role, without the address. */
  recipient: { id: string; role: RecipientRole };
  destination_mode: string;
  transport: string;
  /** SHA-256 of the address, the subject and the text of the message. */
  content_sha256: string;
  /** The first attempt with the current key window. */
  window_started_at: string;
  /** The attempts that sent the message or were about to. */
  attempts: number;
  /** Set when the state is `accepted`. */
  transport_message_id?: string;
  accepted_at?: string;
  /** Set when the state is `failed`: the code and the redacted detail. */
  failure?: { code: string; detail: string };
  failed_at?: string;
  timeline: ReceiptEvent[];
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

  /** The bytes of the captured message of `email`. */
  static capture(email: OutgoingEmail): Buffer {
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
    return Buffer.from(JSON.stringify(message), "utf8");
  }

  private result(key: string, generation: string): DeliveryResult {
    return { transport: CAPTURE_TRANSPORT, transportMessageId: `${key}#${generation}` };
  }

  async send(email: OutgoingEmail): Promise<DeliveryResult> {
    if (email.to.toLowerCase() === BOUNCE_TEST_DESTINATION) {
      throw new PermanentSendError(
        "RECIPIENT_REJECTED",
        "the transport refused the recipient address of the message"
      );
    }
    const data = CaptureTransport.capture(email);
    const key = this.messageKey(email.deliveryKey);
    const stored = await createOnce(this.bucket, key, data, MAX_CAPTURED_BYTES, {
      event_id: email.references.event_id,
      message_sha256: sha256(data),
    });
    if (!stored || (stored.existing && !stored.existing.equals(data))) {
      throw captureConflict();
    }
    return this.result(key, stored.object.generation);
  }

  /**
   * The captured message of the send key of `email`, or undefined when the
   * capture holds none. The capture is the transport's own record, so the
   * answer is authoritative.
   */
  async lookup(email: OutgoingEmail): Promise<DeliveryResult | undefined> {
    const key = this.messageKey(email.deliveryKey);
    let stored: Awaited<ReturnType<typeof readCurrentObject>>;
    try {
      stored = await readCurrentObject(this.bucket, key, MAX_CAPTURED_BYTES);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) throw captureConflict();
      throw error;
    }
    if (!stored) return undefined;
    if (!stored.data.equals(CaptureTransport.capture(email))) {
      throw captureConflict();
    }
    return this.result(key, stored.object.generation);
  }
}

const captureConflict = () =>
  new PermanentEventError(
    "CAPTURE_CONFLICT",
    "a captured message with other content exists for the send key"
  );

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const RECEIPT_STATES = new Set<string>(Object.values(ReceiptState));

/** A stored receipt with the generation that a replacement names. */
export type StoredReceipt = { key: string; receipt: DeliveryReceipt; generation: string };

/**
 * The redacted receipt of each send key, one object per key. Each write has
 * a generation precondition, so concurrent deliveries of one message never
 * overwrite each other without noticing.
 */
export class DeliveryReceiptStore {
  readonly bucket: ObjectStore;
  readonly prefix: string;

  constructor(bucket: ObjectStore, prefix: string = DEFAULT_CAPTURE_PREFIX) {
    this.bucket = bucket;
    this.prefix = parseCapturePrefix(prefix);
  }

  receiptKey(sendKey: string) {
    return `${this.prefix}/receipts/${sendKey}.json`;
  }

  /**
   * The receipt of `sendKey`, or undefined when none exists. An object that
   * is not a version 2 receipt fails with `RECEIPT_CONFLICT`.
   */
  async read(sendKey: string): Promise<StoredReceipt | undefined> {
    const key = this.receiptKey(sendKey);
    let stored: Awaited<ReturnType<typeof readCurrentObject>>;
    try {
      stored = await readCurrentObject(this.bucket, key, MAX_RECEIPT_BYTES);
    } catch (error) {
      if (error instanceof ObjectTooLargeError) return receiptConflict();
      throw error;
    }
    if (!stored) return undefined;
    let receipt: unknown;
    try {
      receipt = JSON.parse(stored.data.toString("utf8"));
    } catch {
      return receiptConflict();
    }
    if (
      !isRecord(receipt) ||
      receipt.version !== RECEIPT_VERSION ||
      typeof receipt.state !== "string" ||
      !RECEIPT_STATES.has(receipt.state) ||
      receipt.delivery_key !== sendKey ||
      typeof receipt.window_started_at !== "string" ||
      typeof receipt.attempts !== "number" ||
      !Array.isArray(receipt.timeline)
    ) {
      return receiptConflict();
    }
    return { key, receipt: receipt as DeliveryReceipt, generation: stored.object.generation };
  }

  /** Creates the receipt. Undefined when a receipt of the key exists. */
  async create(receipt: DeliveryReceipt): Promise<StoredReceipt | undefined> {
    const key = this.receiptKey(receipt.delivery_key);
    try {
      const object = await this.bucket.createObject(key, this.encode(receipt), {
        contentType: JSON_CONTENT_TYPE,
        metadata: { event_id: receipt.event_id },
      });
      return { key, receipt, generation: object.generation };
    } catch (error) {
      if (error instanceof ObjectExistsError) return undefined;
      throw error;
    }
  }

  /**
   * Replaces generation `generation` of the receipt. Undefined when the
   * receipt changed since that generation or was removed.
   */
  async replace(
    receipt: DeliveryReceipt,
    generation: string
  ): Promise<StoredReceipt | undefined> {
    const key = this.receiptKey(receipt.delivery_key);
    try {
      const object = await this.bucket.replaceObject(key, generation, this.encode(receipt), {
        contentType: JSON_CONTENT_TYPE,
        metadata: { event_id: receipt.event_id },
      });
      return { key, receipt, generation: object.generation };
    } catch (error) {
      if (error instanceof ObjectChangedError) return undefined;
      throw error;
    }
  }

  private encode(receipt: DeliveryReceipt): Buffer {
    const data = Buffer.from(JSON.stringify(receipt), "utf8");
    if (data.length > MAX_RECEIPT_BYTES) {
      throw new PermanentEventError(
        "RECEIPT_TOO_LARGE",
        `the receipt is ${data.length} bytes. The limit is ${MAX_RECEIPT_BYTES} bytes.`
      );
    }
    return data;
  }
}

const receiptConflict = (): never => {
  throw new PermanentEventError(
    "RECEIPT_CONFLICT",
    "the receipt of the send key is not a receipt of this message"
  );
};

/** The stores of the handler. Tests can wrap the transport. */
export type NotificationStores = {
  transport: EmailAdapter;
  receipts: DeliveryReceiptStore;
  rejections: ObjectRejectionStore;
  destination: DestinationPolicy;
};

/** The stores of the capture transport. */
export type CaptureStores = NotificationStores & { transport: CaptureTransport };

/** The stores of `bucket` under `prefix`. */
export const notificationStores = (
  bucket: ObjectStore,
  options: { prefix?: string; destination?: DestinationPolicy } = {}
): CaptureStores => {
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
): CaptureStores => {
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
