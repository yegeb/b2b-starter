import { createHash } from "node:crypto";
import {
  ObjectChangedError,
  ObjectExistsError,
  ObjectNotFoundError,
  ObjectTooLargeError,
  type CreateObjectOptions,
  type ObjectStore,
  type StoredObject,
} from "../src/shared/cloud-storage.ts";

/**
 * An in-memory object store for the function tests (CMPE 48A tasks I3 and
 * Q2).
 */

export const md5Base64 = (data: Buffer) =>
  createHash("md5").update(data).digest("base64");

type MemoryObject = StoredObject & { data: Buffer; cacheControl?: string };

type Operation = "createObject" | "replaceObject" | "getObject" | "readObject";

/**
 * An `ObjectStore` in memory with the generation preconditions of Cloud
 * Storage: each write gets a new, larger generation. `fail` makes the next
 * calls of one operation throw.
 */
export class InMemoryObjectStore implements ObjectStore {
  readonly name: string;
  readonly objects = new Map<string, MemoryObject>();
  /** Every generation ever written, also after a replacement. */
  readonly generations = new Map<string, Buffer>();
  private nextGeneration = 1_796_000_000_000_000;
  private failures: Partial<
    Record<Operation, Error[]>
  > = {};
  /** Keys whose create fails after the object is stored. */
  readonly lostResponses = new Set<string>();

  constructor(name: string) {
    this.name = name;
  }

  fail(operation: Operation, error: Error) {
    (this.failures[operation] ??= []).push(error);
  }

  private takeFailure(operation: Operation) {
    const error = this.failures[operation]?.shift();
    if (error) throw error;
  }

  /** Stores `data` at `key` as a new generation, as a direct upload does. */
  put(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): StoredObject {
    const generation = String((this.nextGeneration += 1));
    const stored: MemoryObject = {
      bucket: this.name,
      key,
      generation,
      size: data.length,
      contentType: options.contentType,
      md5Hash: md5Base64(data),
      metadata: { ...(options.metadata ?? {}) },
      data: Buffer.from(data),
      ...(options.cacheControl ? { cacheControl: options.cacheControl } : {}),
    };
    this.objects.set(key, stored);
    this.generations.set(`${key}#${generation}`, stored.data);
    return this.describe(stored);
  }

  delete(key: string) {
    this.objects.delete(key);
  }

  private describe(object: MemoryObject): StoredObject {
    const { data: _data, cacheControl: _cacheControl, ...stored } = object;
    return { ...stored, metadata: { ...stored.metadata } };
  }

  async createObject(
    key: string,
    data: Buffer,
    options: CreateObjectOptions
  ): Promise<StoredObject> {
    this.takeFailure("createObject");
    if (this.objects.has(key)) {
      throw new ObjectExistsError(this.name, key);
    }
    const stored = this.put(key, data, options);
    if (this.lostResponses.delete(key)) {
      throw new Error("socket hang up after the write");
    }
    return stored;
  }

  async replaceObject(
    key: string,
    generation: string,
    data: Buffer,
    options: CreateObjectOptions
  ): Promise<StoredObject> {
    this.takeFailure("replaceObject");
    if (this.objects.get(key)?.generation !== generation) {
      throw new ObjectChangedError(this.name, key, generation);
    }
    return this.put(key, data, options);
  }

  async getObject(key: string): Promise<StoredObject | undefined> {
    this.takeFailure("getObject");
    const object = this.objects.get(key);
    return object ? this.describe(object) : undefined;
  }

  async readObject(
    key: string,
    generation: string,
    maxBytes: number
  ): Promise<Buffer> {
    this.takeFailure("readObject");
    const object = this.objects.get(key);
    if (!object || object.generation !== generation) {
      throw new ObjectNotFoundError(this.name, key, generation);
    }
    if (object.data.length > maxBytes) {
      throw new ObjectTooLargeError(maxBytes);
    }
    return Buffer.from(object.data);
  }

  /** The stored content of `key`. */
  content(key: string): Buffer | undefined {
    return this.objects.get(key)?.data;
  }

  keys(): string[] {
    return [...this.objects.keys()].sort();
  }
}
