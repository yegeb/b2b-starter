import { randomUUID } from "node:crypto";
import { ObjectExistsError, type ObjectStore } from "./cloud-storage.ts";
import type { RejectionRecord, RejectionStore } from "./stores.ts";

/**
 * Rejection records as objects in a private bucket (CMPE 48A tasks Q2 and
 * N2).
 *
 * Each terminal outcome gets one JSON object at
 * `<prefix>rejections/<function>/<message_id>.json`. The key is the Pub/Sub
 * message ID, so a redelivery of a rejected message does not add a second
 * record. A record without a message ID gets a random name.
 */
export class ObjectRejectionStore implements RejectionStore {
  private readonly bucket: ObjectStore;
  private readonly prefix: string;

  /** `prefix` is empty or ends with `/`. */
  constructor(bucket: ObjectStore, prefix = "") {
    if (prefix && !prefix.endsWith("/")) {
      throw new RangeError("the rejection prefix must end with /");
    }
    this.bucket = bucket;
    this.prefix = prefix;
  }

  /** The key of the record of `messageId`. */
  key(functionName: string, messageId: string) {
    return `${this.prefix}rejections/${functionName}/${messageId}.json`;
  }

  async record(record: RejectionRecord): Promise<void> {
    try {
      await this.bucket.createObject(
        this.key(record.function, record.message_id ?? randomUUID()),
        Buffer.from(JSON.stringify(record)),
        { contentType: "application/json" }
      );
    } catch (error) {
      if (!(error instanceof ObjectExistsError)) throw error;
    }
  }
}
