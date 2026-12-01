import { createHash, randomBytes } from "node:crypto";
import { createServer, type AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { medusaIntegrationTestRunner } from "@medusajs/test-utils";
import { QUOTE_MODULE } from "../../../src/modules/quote";
import {
  QuoteDocumentReader,
  quoteDocumentKey,
  quoteDocumentStatusKey,
  type QuoteDocumentRevision,
} from "../../../src/modules/quote/documents";
import type QuoteModuleService from "../../../src/modules/quote/service";
import {
  CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET_ENV,
  CloudStorageBucket,
  createCloudStorageClient,
} from "../../../src/utils/cloud-storage";
import {
  DemoStore,
  generateDemoPasswords,
  seedDemoStore,
} from "../../utils/demo-store";
import { sendQuote } from "../../utils/quotes";
import {
  createEmulatorBucket,
  EmulatorBucket,
  emulatorBucketName,
  requireLocalStorageEmulator,
} from "../../utils/storage-emulator";

/**
 * Quote document access and status (CMPE 48A task Q3).
 *
 * The PDF function (Q2) writes the PDF and the status of each sent revision
 * to a private bucket. This suite writes the same objects to a bucket on a
 * local Cloud Storage emulator, with the keys, metadata and status fields of
 * `apps/functions/fixtures/quote-documents/v1/status-cases.json`, and reads
 * them through the Store and Admin document routes. The application reads
 * its configuration when the suite loads, so the bucket name is set here.
 */

jest.setTimeout(240_000);

const emulatorHost = requireLocalStorageEmulator();
const bucketName = emulatorBucketName("q3-quote-documents");
process.env[CLOUD_STORAGE_QUOTE_DOCUMENTS_BUCKET_ENV] = bucketName;

const passwords = generateDemoPasswords();

const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");

/** Bytes that stand for a rendered PDF of one revision. */
const pdfBytes = (label: string) =>
  Buffer.concat([
    Buffer.from(`%PDF-1.7\n% ${label}\n`),
    randomBytes(2048),
    Buffer.from("\n%%EOF\n"),
  ]);

type Headers = { headers: Record<string, string> };

type Response = {
  status: number;
  headers: Record<string, string>;
  data: any;
  body: Buffer;
};

const quoteNotFound = (id: string) => ({
  type: "not_found",
  message: `Quote id not found: ${id}`,
});

medusaIntegrationTestRunner({
  testSuite: ({ api, getContainer, dbConnection }) => {
    let store: DemoStore;
    let documents: EmulatorBucket;
    let merchant: Headers;
    let buyerA: string;
    let colleagueA: string;
    let buyerB: string;

    beforeAll(async () => {
      documents = await createEmulatorBucket(bucketName);
      store = await seedDemoStore(api, getContainer(), passwords);
    });

    beforeEach(async () => {
      merchant = store.adminHeaders(await store.token("merchant"));
      buyerA = await store.token("buyer_a");
      colleagueA = await store.token("approver_a");
      buyerB = await store.token("buyer_b");
    });

    /** A GET that returns every status with the raw body and follows no redirect. */
    const get = async (url: string, headers: Headers): Promise<Response> => {
      const response = await api.get(url, {
        ...headers,
        responseType: "arraybuffer",
        validateStatus: () => true,
        maxRedirects: 0,
      });
      const body = Buffer.from(response.data);
      let data: unknown;
      try {
        data = JSON.parse(body.toString("utf8"));
      } catch {
        data = undefined;
      }
      return {
        status: response.status,
        headers: response.headers,
        data,
        body,
      };
    };

    const storeStatus = (quoteId: string, token?: string) =>
      get(`/store/quotes/${quoteId}/document`, store.headers(token));
    const storeFile = (quoteId: string, token?: string) =>
      get(`/store/quotes/${quoteId}/document/file`, store.headers(token));
    const adminStatus = (quoteId: string, headers: Headers = merchant) =>
      get(`/admin/quotes/${quoteId}/document`, headers);
    const adminFile = (quoteId: string, headers: Headers = merchant) =>
      get(`/admin/quotes/${quoteId}/document/file`, headers);

    /** A quote of `account` for one webcam, not sent yet. */
    const requestQuote = async (
      account: "buyer_a" | "buyer_b" = "buyer_a"
    ): Promise<string> => {
      const token = account === "buyer_a" ? buyerA : buyerB;
      const cart = await store.createCart(account, token);
      return (
        await api.post(
          "/store/quotes",
          { cart_id: cart.id },
          store.headers(token)
        )
      ).data.quote.id;
    };

    /** The merchant sends the quote, and the revision row it recorded. */
    const send = async (quoteId: string): Promise<QuoteDocumentRevision> => {
      const sent = await sendQuote(api, quoteId, merchant);
      return {
        quote_id: quoteId,
        revision: sent.revision.revision,
        event_id: sent.revision.event_id,
        snapshot_hash: sent.revision.snapshot_hash,
      };
    };

    const write = (key: string, data: Buffer, options: any) =>
      documents.bucket.createObject(key, Readable.from([data]), options);

    /** The PDF and the `ready` status, as the PDF function writes them. */
    const writeReady = async (revision: QuoteDocumentRevision, pdf: Buffer) => {
      const object = await write(quoteDocumentKey(revision), pdf, {
        contentType: "application/pdf",
        metadata: {
          event_id: revision.event_id,
          quote_id: revision.quote_id,
          revision: String(revision.revision),
          snapshot_hash: revision.snapshot_hash,
          pdf_sha256: sha256(pdf),
        },
      });
      await writeStatus(revision, {
        state: "ready",
        generation: object.generation,
        snapshot_hash: revision.snapshot_hash,
        pdf_sha256: sha256(pdf),
        bytes: pdf.length,
      });
      return object;
    };

    const writeStatus = (
      revision: QuoteDocumentRevision,
      fields: Record<string, unknown>
    ) =>
      write(
        quoteDocumentStatusKey(revision),
        Buffer.from(
          JSON.stringify({
            version: 1,
            event_id: revision.event_id,
            quote_id: revision.quote_id,
            revision: revision.revision,
            object: quoteDocumentKey(revision),
            updated_at: "2026-12-01T10:00:00.000Z",
            ...fields,
          })
        ),
        { contentType: "application/json" }
      );

    /** A ready quote of buyer A, with its PDF bytes. */
    const readyQuote = async () => {
      const quoteId = await requestQuote();
      const revision = await send(quoteId);
      const pdf = pdfBytes(revision.event_id);
      await writeReady(revision, pdf);
      return { quoteId, revision, pdf };
    };

    /**
     * The response points to no object: no redirect, no `Location`, no
     * storage host, bucket, object key or signed URL parameter in the
     * headers or in a body other than the expected PDF bytes.
     */
    const expectNoObjectLocation = (response: Response, pdf?: Buffer) => {
      expect(response.status >= 300 && response.status < 400).toBe(false);
      expect(response.headers.location).toBeUndefined();
      const body = pdf && response.body.equals(pdf) ? "" : response.body.toString("latin1");
      const text = `${JSON.stringify(response.headers)} ${body}`.toLowerCase();
      for (const marker of [
        "storage.googleapis.com",
        "storage.cloud.google.com",
        emulatorHost,
        bucketName,
        "quotes/",
        "X-Goog-Signature",
        "X-Goog-Credential",
        "X-Goog-Algorithm",
        "X-Goog-Expires",
        "GoogleAccessId",
        "Signature=",
      ]) {
        expect(text).not.toContain(marker.toLowerCase());
      }
    };

    /** The response points to no object and holds no PDF bytes. */
    const expectNoDocument = (response: Response) => {
      expectNoObjectLocation(response);
      expect(response.body.toString("latin1")).not.toContain("%PDF");
    };

    describe("a ready document", () => {
      it("serves the stored bytes to the buyer who owns the quote", async () => {
        const { quoteId, revision, pdf } = await readyQuote();

        const status = await storeStatus(quoteId, buyerA);
        expectNoDocument(status);
        expect(status.status).toBe(200);
        expect(status.headers["cache-control"]).toBe("private, no-store");
        expect(status.data).toEqual({
          quote_document: {
            quote_id: quoteId,
            revision: 1,
            reference: revision.event_id,
            state: "ready",
            bytes: pdf.length,
            sha256: sha256(pdf),
            updated_at: "2026-12-01T10:00:00.000Z",
          },
        });

        const file = await storeFile(quoteId, buyerA);
        expectNoObjectLocation(file, pdf);
        expect(file.status).toBe(200);
        expect(file.body.equals(pdf)).toBe(true);
        expect(file.headers).toEqual(
          expect.objectContaining({
            "content-type": "application/pdf",
            "content-length": String(pdf.length),
            "content-disposition": `attachment; filename="quote-${quoteId}-r1.pdf"`,
            "cache-control": "private, no-store",
            "x-content-type-options": "nosniff",
          })
        );
      });

      it("serves the same bytes to a merchant through the Admin routes", async () => {
        const { quoteId, pdf } = await readyQuote();

        const status = await adminStatus(quoteId);
        expectNoDocument(status);
        expect(status.status).toBe(200);
        expect(status.data.quote_document).toEqual(
          expect.objectContaining({ state: "ready", sha256: sha256(pdf) })
        );
        const file = await adminFile(quoteId);
        expectNoObjectLocation(file, pdf);
        expect(file.status).toBe(200);
        expect(file.body.equals(pdf)).toBe(true);
      });
    });

    describe("a pending document", () => {
      it("answers 202 pending after the send and before the function writes a status", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);

        for (const response of [
          await storeStatus(quoteId, buyerA),
          await adminStatus(quoteId),
        ]) {
          expect(response.status).toBe(202);
          expect(response.data).toEqual({
            quote_document: {
              quote_id: quoteId,
              revision: 1,
              reference: revision.event_id,
              state: "pending",
            },
          });
        }
        for (const response of [
          await storeFile(quoteId, buyerA),
          await adminFile(quoteId),
        ]) {
          expect(response.status).toBe(409);
          expect(response.data).toEqual({
            type: "conflict",
            message: "The quote document is pending",
            state: "pending",
          });
        }
      });

      it("stays pending when a PDF exists without a status", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        await write(quoteDocumentKey(revision), pdfBytes("no status"), {
          contentType: "application/pdf",
        });

        expect((await storeStatus(quoteId, buyerA)).status).toBe(202);
        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(409);
        expectNoDocument(file);
      });

      it("counts a status of another request as no status", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        const pdf = pdfBytes("other request");
        await write(quoteDocumentKey(revision), pdf, {
          contentType: "application/pdf",
        });
        await writeStatus(revision, {
          event_id: `${revision.event_id}-forged`,
          state: "ready",
          generation: "1",
          snapshot_hash: revision.snapshot_hash,
          pdf_sha256: sha256(pdf),
          bytes: pdf.length,
        });

        expect((await storeStatus(quoteId, buyerA)).data.quote_document.state).toBe(
          "pending"
        );
        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(409);
        expectNoDocument(file);
      });
    });

    describe("a failed document", () => {
      it("returns the code and the redacted reason of the status object", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        await writeStatus(revision, {
          state: "failed",
          code: "INVALID_SNAPSHOT",
          reason: "INVALID_SNAPSHOT: items[0].quantity is not a positive decimal",
        });

        for (const response of [
          await storeStatus(quoteId, buyerA),
          await adminStatus(quoteId),
        ]) {
          expect(response.status).toBe(200);
          expect(response.data).toEqual({
            quote_document: {
              quote_id: quoteId,
              revision: 1,
              reference: revision.event_id,
              state: "failed",
              code: "INVALID_SNAPSHOT",
              reason:
                "INVALID_SNAPSHOT: items[0].quantity is not a positive decimal",
              updated_at: "2026-12-01T10:00:00.000Z",
            },
          });
        }
        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(409);
        expect(file.data.state).toBe("failed");
      });

      it("reports a revision that the worker could not publish as failed", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        await dbConnection.raw(
          `UPDATE "quote_revision" SET "status" = 'failed', "failed_at" = now() WHERE "event_id" = ?`,
          [revision.event_id]
        );

        const response = await storeStatus(quoteId, buyerA);
        expect(response.status).toBe(200);
        expect(response.data.quote_document).toEqual({
          quote_id: quoteId,
          revision: 1,
          reference: revision.event_id,
          state: "failed",
          code: "PUBLICATION_FAILED",
          reason: "PUBLICATION_FAILED: the document request was not delivered",
          updated_at: null,
        });
      });

      it("refuses a PDF whose bytes no longer match the ready status", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        const pdf = pdfBytes("tampered");
        const object = await writeReady(revision, pdf);
        // Replace the PDF with other bytes and the same metadata.
        const storage = documents.bucket.storage.bucket(bucketName);
        await storage.file(quoteDocumentKey(revision)).save(pdfBytes("other"), {
          resumable: false,
          contentType: "application/pdf",
          metadata: { metadata: object.metadata },
        });

        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(409);
        expect(file.data).toEqual({
          type: "conflict",
          message: "The quote document is not available",
        });
        expectNoDocument(file);
      });
    });

    describe("a PDF that does not match its digest", () => {
      it("refuses bytes whose SHA-256 differs from the status and the metadata", async () => {
        const quoteId = await requestQuote();
        const revision = await send(quoteId);
        const pdf = pdfBytes("wrong digest");
        const digest = sha256(Buffer.from("other bytes"));
        const object = await write(quoteDocumentKey(revision), pdf, {
          contentType: "application/pdf",
          metadata: {
            event_id: revision.event_id,
            quote_id: revision.quote_id,
            revision: String(revision.revision),
            snapshot_hash: revision.snapshot_hash,
            pdf_sha256: digest,
          },
        });
        await writeStatus(revision, {
          state: "ready",
          generation: object.generation,
          snapshot_hash: revision.snapshot_hash,
          pdf_sha256: digest,
          bytes: pdf.length,
        });

        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(409);
        expect(file.data).toEqual({
          type: "conflict",
          message: "The quote document is not available",
        });
        expectNoDocument(file);
      });
    });

    describe("missing documents", () => {
      it("answers 404 for a quote that has no sent revision", async () => {
        const quoteId = await requestQuote();
        const notFound = {
          type: "not_found",
          message: `Quote document not found: ${quoteId}`,
        };
        for (const response of [
          await storeStatus(quoteId, buyerA),
          await storeFile(quoteId, buyerA),
          await adminStatus(quoteId),
          await adminFile(quoteId),
        ]) {
          expect(response.status).toBe(404);
          expect(response.data).toEqual(notFound);
        }
      });

      it("answers the same 404 for an unknown quote as for a quote of another buyer", async () => {
        for (const response of [
          await storeStatus("quo_unknown", buyerA),
          await storeFile("quo_unknown", buyerA),
          await adminStatus("quo_unknown"),
          await adminFile("quo_unknown"),
        ]) {
          expect(response.status).toBe(404);
          expect(response.data).toEqual(quoteNotFound("quo_unknown"));
        }
      });
    });

    describe("refused access", () => {
      it("refuses a buyer of the same company and a buyer of another company with the 404 of an unknown quote", async () => {
        const { quoteId } = await readyQuote();
        for (const token of [colleagueA, buyerB]) {
          for (const response of [
            await storeStatus(quoteId, token),
            await storeFile(quoteId, token),
          ]) {
            expect(response.status).toBe(404);
            expect(response.data).toEqual(quoteNotFound(quoteId));
            expectNoDocument(response);
          }
        }
      });

      it("refuses an anonymous Store request", async () => {
        const { quoteId } = await readyQuote();
        for (const response of [
          await storeStatus(quoteId),
          await storeFile(quoteId),
        ]) {
          expect(response.status).toBe(401);
          expectNoDocument(response);
        }
      });

      it("refuses an anonymous Admin request and a buyer token on the Admin routes", async () => {
        const { quoteId } = await readyQuote();
        for (const headers of [
          { headers: {} },
          store.adminHeaders(buyerA),
          store.adminHeaders("not-a-token"),
        ]) {
          for (const response of [
            await adminStatus(quoteId, headers),
            await adminFile(quoteId, headers),
          ]) {
            expect(response.status).toBe(401);
            expectNoDocument(response);
          }
        }
      });

      it("never serves another quote's object for a key or revision in the request", async () => {
        const own = await readyQuote();
        const otherQuoteId = await requestQuote("buyer_b");
        const other = await send(otherQuoteId);
        await writeReady(other, pdfBytes("buyer b"));

        // The owner of one quote names the other quote, its key and its revision.
        for (const url of [
          `/store/quotes/${otherQuoteId}/document/file`,
          `/store/quotes/${encodeURIComponent(quoteDocumentKey(other))}/document/file`,
          `/store/quotes/${own.quoteId}/document/file?key=${encodeURIComponent(quoteDocumentKey(other))}`,
          `/store/quotes/${own.quoteId}/document/file?quote_id=${otherQuoteId}&revision=1`,
        ]) {
          const response = await get(url, store.headers(buyerA));
          expect(response.body.includes(Buffer.from("buyer b"))).toBe(false);
          if (response.status === 200) {
            // Only the caller's own quote is served, whatever the query says.
            expect(response.body.equals(own.pdf)).toBe(true);
          } else {
            expect(response.status).toBe(404);
          }
        }
      });
    });

    describe("the recorded revision selects the document", () => {
      it("does not serve the PDF of an earlier revision after a newer send", async () => {
        const { quoteId, revision: first, pdf: firstPdf } = await readyQuote();
        expect((await storeFile(quoteId, buyerA)).body.equals(firstPdf)).toBe(
          true
        );

        await api.post(
          `/store/quotes/${quoteId}/reject`,
          {},
          store.headers(buyerA)
        );
        const second = await send(quoteId);
        expect(second.revision).toBe(2);

        const pending = await storeStatus(quoteId, buyerA);
        expect(pending.status).toBe(202);
        expect(pending.data.quote_document).toEqual(
          expect.objectContaining({ revision: 2, state: "pending" })
        );
        const refused = await storeFile(quoteId, buyerA);
        expect(refused.status).toBe(409);
        expect(refused.body.includes(firstPdf.subarray(0, 64))).toBe(false);
        // The first PDF is still in the bucket.
        expect((await documents.download(quoteDocumentKey(first))).equals(firstPdf)).toBe(true);

        const secondPdf = pdfBytes(second.event_id);
        await writeReady(second, secondPdf);
        const file = await storeFile(quoteId, buyerA);
        expect(file.status).toBe(200);
        expect(file.body.equals(secondPdf)).toBe(true);
        expect(file.headers["content-disposition"]).toBe(
          `attachment; filename="quote-${quoteId}-r2.pdf"`
        );
      });
    });

    describe("storage failures", () => {
      /** A loopback port that refuses connections, because nothing listens. */
      const closedPort = async () => {
        const server = createServer();
        await new Promise<void>((resolve) =>
          server.listen(0, "127.0.0.1", resolve)
        );
        const { port } = server.address() as AddressInfo;
        await new Promise((resolve) => server.close(resolve));
        return port;
      };

      it("answers 503 without provider details when Cloud Storage is unreachable", async () => {
        const { quoteId } = await readyQuote();
        const quotes = getContainer().resolve<QuoteModuleService>(
          QUOTE_MODULE
        ) as unknown as { documents_: QuoteDocumentReader | undefined };
        const reader = quotes.documents_;
        quotes.documents_ = new QuoteDocumentReader(
          new CloudStorageBucket(
            createCloudStorageClient({
              emulatorHost: `127.0.0.1:${await closedPort()}`,
            }),
            bucketName
          )
        );
        try {
          for (const response of [
            await storeStatus(quoteId, buyerA),
            await storeFile(quoteId, buyerA),
          ]) {
            expect(response.status).toBe(503);
            expect(response.data).toEqual({
              type: "unavailable",
              message: "The quote document is temporarily unavailable",
            });
          }
        } finally {
          quotes.documents_ = reader;
        }
      });
    });
  },
});
