import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buildCloudStorageClientConfig,
  CloudStorageBucket,
  createCloudStorageClient,
  readCurrentObject,
} from "../src/shared/cloud-storage.ts";
import type { QuoteDocumentRequestedEnvelope } from "../src/shared/contract.ts";
import type { TriggerLogEntry } from "../src/shared/trigger.ts";
import type { DocumentStatus } from "../src/quote-document/documents.ts";
import { EmulatorProject, requireLoopbackEmulator } from "./emulator.ts";
import { attributesOf } from "./fixtures.ts";
import { readPdfText } from "./pdf-text.ts";
import {
  A3_FIXTURE,
  A3_SNAPSHOT_HASH,
  fractionalSnapshot,
  quoteRequest,
} from "./quote-fixtures.ts";

/**
 * Local run of the quote document function (CMPE 48A task Q2). The Pub/Sub
 * emulator pushes quote document requests to `quoteDocument`, which the
 * Functions Framework serves from `src/index.ts` as a deployed function
 * does. The function writes to the Cloud Storage emulator.
 *
 * | Variable                      | Use                                                    |
 * | ----------------------------- | ------------------------------------------------------ |
 * | `PUBSUB_EMULATOR_HOST`        | A loopback Pub/Sub emulator, for example `127.0.0.1:8085` |
 * | `CLOUD_STORAGE_EMULATOR_HOST` | A loopback fake-gcs-server, for example `127.0.0.1:4443` |
 * | `FUNCTION_TEST_LISTEN_HOST`   | Function listen address. Default `127.0.0.1`           |
 * | `FUNCTION_TEST_PUSH_HOST`     | Function host as the emulator container sees it. Default `host.docker.internal` |
 * | `FUNCTION_TEST_OUTPUT_DIR`    | Function log and run summary. Default a temporary folder |
 */

const MAX_READ_BYTES = 64 * 1024 * 1024;
const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

const pubSubHost = requireLoopbackEmulator();
const storageConfig = buildCloudStorageClientConfig();
const storageHost = storageConfig.emulatorHost;
if (!storageHost || !LOOPBACK_HOSTS.includes(new URL(`http://${storageHost}`).hostname)) {
  throw new Error(
    "The quote document emulator tests need CLOUD_STORAGE_EMULATOR_HOST to point at a local Cloud Storage emulator"
  );
}
const listenHost = process.env.FUNCTION_TEST_LISTEN_HOST?.trim() || "127.0.0.1";
const pushHost = process.env.FUNCTION_TEST_PUSH_HOST?.trim() || "host.docker.internal";
const functionsDir = fileURLToPath(new URL("..", import.meta.url));
const functionScript = fileURLToPath(new URL("./quote-function.ts", import.meta.url));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const eventually = async <T>(check: () => Promise<T> | T, timeoutMs = 30_000): Promise<T> => {
  const until = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > until) throw error;
      await sleep(100);
    }
  }
};

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, listenHost, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe("quote document function behind the Pub/Sub and Cloud Storage emulators", () => {
  const run = randomBytes(4).toString("hex");
  const project = new EmulatorProject(pubSubHost, `q2-fn-${run}`);
  const topic = `quote-documents-${run}`;
  const bucketName = `q2-documents-${run}`;
  const storage = createCloudStorageClient(storageConfig);
  const bucket = new CloudStorageBucket(storage, bucketName);
  const summary: Record<string, unknown> = { run, pubsub: pubSubHost, storage: storageHost };
  let outputDir: string;
  let child: ChildProcess | undefined;
  let output = "";

  const logs = (): TriggerLogEntry[] =>
    output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line) as TriggerLogEntry)
      .filter((entry) => typeof entry.outcome === "string");

  /** The single delivery of a message, once the function logged it. */
  const deliveryOf = (messageId: string) =>
    eventually(() => {
      const found = logs().filter((entry) => entry.message_id === messageId);
      expect(found).toHaveLength(1);
      return found[0]!;
    });

  const publish = async (envelope: QuoteDocumentRequestedEnvelope) => {
    const [id] = await project.publish(topic, [
      { data: Buffer.from(JSON.stringify(envelope), "utf8"), attributes: attributesOf(envelope) },
    ]);
    return id!;
  };

  const status = async (quoteId: string, revision: number) => {
    const stored = await readCurrentObject(bucket, `quotes/${quoteId}/r${revision}.status.json`, MAX_READ_BYTES);
    return stored ? (JSON.parse(stored.data.toString("utf8")) as DocumentStatus) : undefined;
  };

  const pdf = async (quoteId: string, revision: number) => {
    const stored = await readCurrentObject(bucket, `quotes/${quoteId}/r${revision}.pdf`, MAX_READ_BYTES);
    if (!stored) throw new Error(`No PDF for ${quoteId} r${revision}`);
    return stored;
  };

  beforeAll(async () => {
    outputDir =
      process.env.FUNCTION_TEST_OUTPUT_DIR?.trim() || (await mkdtemp(join(tmpdir(), "q2-quote-")));
    await mkdir(outputDir, { recursive: true });
    await storage.createBucket(bucketName);
    const port = await freePort();
    const started = spawn(process.execPath, [functionScript], {
      cwd: functionsDir,
      env: {
        ...process.env,
        NODE_OPTIONS: "",
        CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET: bucketName,
        QUOTE_FUNCTION_HOST: listenHost,
        QUOTE_FUNCTION_PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child = started;
    started.stdout?.on("data", (chunk) => (output += chunk));
    started.stderr?.on("data", (chunk) => (output += chunk));
    await eventually(() => {
      if (started.exitCode !== null || started.signalCode !== null) {
        throw new Error(`The function stopped before it was ready:\n${output}`);
      }
      expect(output).toContain("QUOTE_FUNCTION_READY");
    }, 20_000);
    await project.createTopic(topic);
    await project.createPushSubscription(
      `${topic}-push`,
      topic,
      `http://${pushHost}:${port}/${project.topicPath(topic)}`,
      { retryPolicy: { minimumBackoff: "1s", maximumBackoff: "2s" } }
    );
  });

  afterAll(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child!.once("exit", resolve));
      child.kill("SIGTERM");
      await exited;
    }
    if (!outputDir) return;
    await writeFile(join(outputDir, `quote-function-${run}.log`), output);
    await writeFile(
      join(outputDir, `quote-document-summary-${run}.json`),
      `${JSON.stringify(summary, null, 2)}\n`
    );
  });

  it("renders the A3 request into one private PDF, also after a duplicate and a replay", async () => {
    const request = quoteRequest(`quo_q2a3${run}`, 1);
    const first = await publish(request);
    expect(await deliveryOf(first)).toEqual(
      expect.objectContaining({ outcome: "processed", event_id: request.event_id })
    );
    const created = await pdf(request.quote_id, 1);
    expect(created.object.metadata).toEqual(
      expect.objectContaining({
        event_id: request.event_id,
        revision: "1",
        snapshot_hash: A3_SNAPSHOT_HASH,
      })
    );
    const text = await readPdfText(created.data);
    expect(text.rows).toEqual(
      expect.arrayContaining([
        "Quote #1",
        `Reference ${request.quote_id}`,
        "Currency EUR",
        "1080p HD Pro Webcam 2 24.00 0.00 48.00",
        "Total EUR 48.00",
      ])
    );
    const ready = await status(request.quote_id, 1);
    expect(ready).toEqual(
      expect.objectContaining({ state: "ready", generation: created.object.generation })
    );

    // The worker can publish one event twice, and an operator can replay it.
    const duplicate = await publish(request);
    const replay = await publish(request);
    expect((await deliveryOf(duplicate)).outcome).toBe("processed");
    expect((await deliveryOf(replay)).outcome).toBe("processed");
    expect((await pdf(request.quote_id, 1)).object.generation).toBe(created.object.generation);
    expect(await status(request.quote_id, 1)).toEqual(ready);
    const [files] = await storage.bucket(bucketName).getFiles({ prefix: `quotes/${request.quote_id}/` });
    expect(files.map((file) => file.name).sort()).toEqual([
      `quotes/${request.quote_id}/r1.pdf`,
      `quotes/${request.quote_id}/r1.status.json`,
    ]);
    summary.a3 = {
      object: created.object.key,
      generation: created.object.generation,
      bytes: created.object.size,
      rows: text.rows,
      deliveries: [first, duplicate, replay].map((id) => logs().find((entry) => entry.message_id === id)?.outcome),
    };
  });

  /** The ACL entries of `key` that grant access to every caller. */
  const publicGrants = async (key: string) => {
    const [entries] = await storage.bucket(bucketName).file(key).acl.get();
    return (Array.isArray(entries) ? entries : [entries])
      .map((entry) => `${entry.entity} ${entry.role}`)
      .filter((grant) => /^all(Authenticated)?Users /.test(grant));
  };

  it("writes the PDF, the status and the rejection records without public access (Q3)", async () => {
    // A control object: the emulator records a public-read ACL, so the check below can fail.
    const control = `controls/public-${run}.txt`;
    await storage.bucket(bucketName).file(control).save("control", {
      resumable: false,
      predefinedAcl: "publicRead",
    });
    expect(await publicGrants(control)).toEqual(["allUsers READER"]);
    await storage.bucket(bucketName).file(control).delete();

    const request = quoteRequest(`quo_q3acl${run}`, 1);
    expect((await deliveryOf(await publish(request))).outcome).toBe("processed");
    const snapshot = structuredClone(A3_FIXTURE.snapshot) as Record<string, any>;
    snapshot.lines[0].quantity = "two";
    const invalid = quoteRequest(`quo_q3aclfail${run}`, 1, snapshot);
    expect((await deliveryOf(await publish(invalid))).outcome).toBe("rejected");
    expect((await status(invalid.quote_id, 1))?.state).toBe("failed");

    const [files] = await storage.bucket(bucketName).getFiles();
    const keys = files.map((file) => file.name);
    expect(keys).toEqual(
      expect.arrayContaining([
        `quotes/${request.quote_id}/r1.pdf`,
        `quotes/${request.quote_id}/r1.status.json`,
        `quotes/${invalid.quote_id}/r1.status.json`,
        expect.stringMatching(/^rejections\/quote-document\//),
      ])
    );
    for (const key of keys) {
      expect({ key, grants: await publicGrants(key) }).toEqual({ key, grants: [] });
    }
    summary.private_objects = keys.length;
  });

  it("renders fractional prices, tax and shipping from the snapshot amounts", async () => {
    const request = quoteRequest(`quo_q2frac${run}`, 1, fractionalSnapshot());
    expect((await deliveryOf(await publish(request))).outcome).toBe("processed");
    const text = await readPdfText((await pdf(request.quote_id, 1)).data);
    expect(text.rows).toEqual(
      expect.arrayContaining([
        `Reference ${request.quote_id}`,
        "Currency EUR",
        "Desk lamp 3 19.99 14.99 74.96",
        "Shipping: Standard shipping 10.00 2.50 12.50",
        "Tax 17.49",
        "Total EUR 87.46",
      ])
    );
    summary.fractional = { rows: text.rows };
  });

  it("leaves a newer revision intact when an older revision is replayed after it", async () => {
    const quoteId = `quo_q2rev${run}`;
    const older = quoteRequest(quoteId, 1);
    const newer = quoteRequest(quoteId, 2, fractionalSnapshot());
    expect((await deliveryOf(await publish(older))).outcome).toBe("processed");
    expect((await deliveryOf(await publish(newer))).outcome).toBe("processed");
    const newerPdf = await pdf(quoteId, 2);
    const newerStatus = await status(quoteId, 2);
    expect((await deliveryOf(await publish(older))).outcome).toBe("processed");
    expect((await pdf(quoteId, 2)).object.generation).toBe(newerPdf.object.generation);
    expect(await status(quoteId, 2)).toEqual(newerStatus);
    expect((await readPdfText((await pdf(quoteId, 2)).data)).rows).toContain("Total EUR 87.46");
    summary.older_replay = {
      newer_generation: newerPdf.object.generation,
      newer_generation_after_replay: (await pdf(quoteId, 2)).object.generation,
    };
  });

  it("records a terminal failed status for a corrupted or mismatched object", async () => {
    const corrupted = quoteRequest(`quo_q2bad${run}`, 1);
    expect((await deliveryOf(await publish(corrupted))).outcome).toBe("processed");
    const stored = await pdf(corrupted.quote_id, 1);
    // Replace the bytes and keep the metadata, without a precondition.
    await storage.bucket(bucketName).file(stored.object.key).save(Buffer.from("%PDF-1.3 corrupted"), {
      resumable: false,
      contentType: "application/pdf",
      metadata: { metadata: stored.object.metadata },
    });
    const afterCorruption = await publish(corrupted);
    expect(await deliveryOf(afterCorruption)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        terminal: true,
        code: "DOCUMENT_MISMATCH",
        reason: "DOCUMENT_MISMATCH: the stored document bytes do not match their digest",
      })
    );
    expect(await status(corrupted.quote_id, 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "DOCUMENT_MISMATCH" })
    );

    const mismatched = quoteRequest(`quo_q2other${run}`, 1);
    await storage.bucket(bucketName).file(`quotes/${mismatched.quote_id}/r1.pdf`).save(
      Buffer.from("%PDF-1.3 other"),
      {
        resumable: false,
        contentType: "application/pdf",
        metadata: {
          metadata: {
            event_id: mismatched.event_id,
            quote_id: mismatched.quote_id,
            revision: "1",
            snapshot_hash: "0".repeat(64),
          },
        },
      }
    );
    expect(await deliveryOf(await publish(mismatched))).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        reason: "DOCUMENT_MISMATCH: the stored document has another snapshot hash",
      })
    );
    expect(await status(mismatched.quote_id, 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "DOCUMENT_MISMATCH" })
    );
    const rejection = await readCurrentObject(bucket, `rejections/quote-document/${afterCorruption}.json`, MAX_READ_BYTES);
    expect(JSON.parse(rejection!.data.toString("utf8"))).toEqual(
      expect.objectContaining({ event_id: corrupted.event_id, code: "DOCUMENT_MISMATCH" })
    );
    summary.mismatch = {
      corrupted: await status(corrupted.quote_id, 1),
      other_snapshot: await status(mismatched.quote_id, 1),
    };
  });

  it("rejects malformed input on its first delivery and processes the valid work after it", async () => {
    const snapshot = structuredClone(A3_FIXTURE.snapshot) as Record<string, any>;
    snapshot.lines[0].quantity = "two";
    const invalid = quoteRequest(`quo_q2inv${run}`, 1, snapshot);
    const valid = quoteRequest(`quo_q2next${run}`, 1);
    const [malformedId, invalidId, validId] = await project.publish(topic, [
      { data: Buffer.from("{", "utf8"), attributes: attributesOf(valid) },
      { data: Buffer.from(JSON.stringify(invalid), "utf8"), attributes: attributesOf(invalid) },
      { data: Buffer.from(JSON.stringify(valid), "utf8"), attributes: attributesOf(valid) },
    ]);
    expect(await deliveryOf(malformedId!)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "MALFORMED_JSON", terminal: true })
    );
    expect(await deliveryOf(invalidId!)).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "INVALID_SNAPSHOT",
        reason: "INVALID_SNAPSHOT: missing or invalid snapshot fields: lines[0].quantity",
      })
    );
    expect((await deliveryOf(validId!)).outcome).toBe("processed");
    expect((await status(valid.quote_id, 1))?.state).toBe("ready");
    expect(await status(invalid.quote_id, 1)).toEqual(
      expect.objectContaining({ state: "failed", code: "INVALID_SNAPSHOT" })
    );
    // A terminal answer acknowledges the message: no redelivery follows.
    await sleep(3_000);
    for (const id of [malformedId!, invalidId!, validId!]) {
      expect(logs().filter((entry) => entry.message_id === id)).toHaveLength(1);
    }
    summary.malformed = {
      outcomes: [malformedId, invalidId, validId].map(
        (id) => logs().find((entry) => entry.message_id === id)?.code ?? "processed"
      ),
    };
  });
});
