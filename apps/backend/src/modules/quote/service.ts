import type { Context, IModuleService } from "@medusajs/framework/types";
import type { EntityManager } from "@medusajs/framework/mikro-orm/knex";
import {
  CommonEvents,
  EmitEvents,
  generateEntityId,
  InjectManager,
  InjectTransactionManager,
  MedusaContext,
  MedusaError,
  MedusaService,
  moduleEventBuilderFactory,
} from "@medusajs/framework/utils";
import {
  measurePublicationEnvelope,
  PUBLICATION_ENVELOPE_VERSION,
  PUBLICATION_MESSAGE_MAX_BYTES,
  PublicationKind,
  PublicationTopic,
  quoteDocumentRequestedEventId,
  quoteDocumentRequestedIntent,
  type QuoteDocumentRequestedEnvelope,
  type QuoteDocumentSnapshot,
} from "../publication/envelopes";
import {
  claimOutboxRows,
  failOutboxRow,
  markOutboxRowPublished,
  replayOutboxRows,
  scheduleOutboxRowRetry,
  type ClaimedPublicationIntent,
  type ClaimPublicationIntentsInput,
  type ReplayedPublicationIntents,
  type ReplayPublicationIntentsInput,
} from "../publication/outbox-store";
import type {
  PublicationPublisher,
  PublisherLogger,
} from "../publication/publisher";
import { PublicationPublisherHost } from "../publication/publisher-host";
import type { PublicationPublisherConfig } from "../../utils/pubsub-config";
import {
  CloudStorageBucket,
  createCloudStorageClient,
  type CloudStorageConfig,
} from "../../utils/cloud-storage";
import { QuoteDocumentReader } from "./documents";
import {
  Message,
  Quote,
  QUOTE_SENDABLE_STATUSES,
  QuoteRevision,
  type QuoteSendableStatus,
} from "./models";
import { assertQuoteDocumentSnapshot, quoteSnapshotHash } from "./snapshot";

export type QuoteModuleOptions = {
  /** The worker publisher of `quote_revision`. See `src/utils/pubsub-config.ts`. */
  publisher?: PublicationPublisherConfig;
  /** The quote documents bucket (task Q3). See `src/utils/cloud-storage.ts`. */
  storage?: CloudStorageConfig;
};

/** The reviewed content of a quote draft, as the merchant preview saw it. */
export type ObservedQuoteEdit = {
  edit_version: number;
  snapshot_hash: string;
};

export type SendQuoteRevisionInput = {
  quote_id: string;
  /** The edit version that the merchant preview returned. */
  edit_version: number;
  /** The snapshot of the draft, read under the draft order lock. */
  snapshot: QuoteDocumentSnapshot;
};

/** One sent revision of a quote, as the send returns it. */
export type SentQuoteRevision = {
  id: string;
  quote_id: string;
  revision: number;
  from_status: QuoteSendableStatus;
  edit_version: number;
  event_id: string;
  snapshot: QuoteDocumentSnapshot;
  snapshot_hash: string;
  sent_at: Date;
};

export type SendQuoteRevisionResult = SentQuoteRevision & {
  /** False when the request repeated a send that already committed. */
  created: boolean;
};

export type RevertQuoteRevisionInput = {
  id: string;
  quote_id: string;
  from_status: QuoteSendableStatus;
};

type QuoteRow = {
  id: string;
  status: string;
  edit_version: number;
  edit_fingerprint: string | null;
};

type RevisionRow = Omit<SentQuoteRevision, "sent_at"> & {
  created_at: Date | string;
};

const REVISION_COLUMNS = `"id", "quote_id", "revision", "from_status",
  "edit_version", "event_id", "snapshot", "snapshot_hash", "created_at"`;

const toRevision = ({ created_at, ...row }: RevisionRow): SentQuoteRevision => ({
  ...row,
  sent_at: new Date(created_at),
});

const requireQuoteId = (value: unknown): string => {
  if (typeof value !== "string" || !value) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "A quote ID is required"
    );
  }
  return value;
};

const requireEditVersion = (value: unknown): number => {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      "edit_version must be a non-negative integer"
    );
  }
  return value as number;
};

const notFound = (quoteId: string) =>
  new MedusaError(
    MedusaError.Types.NOT_FOUND,
    `Quote id not found: ${quoteId}`
  );

/**
 * The `quote.quote.updated` event of a status change by SQL. The generated
 * `updateQuotes` emits the same event, so subscribers see a send as before.
 * `@EmitEvents()` sends it after the commit, in the workflow's event group.
 */
const quoteUpdated = moduleEventBuilderFactory({
  source: "quote",
  action: CommonEvents.UPDATED,
  object: "quote",
});

/** The message of a send that names a stale edit version. */
export const QUOTE_CHANGED_MESSAGE =
  "The quote changed after you reviewed it. Review the quote again.";

/** The message of a buyer accept whose draft changed after the last send. */
export const QUOTE_CHANGED_AFTER_SEND_MESSAGE =
  "The quote changed after it was sent. Ask the merchant to send it again.";

/**
 * Quotes, their messages and their sent revisions (CMPE 48A task Q1 adds the
 * revisions).
 *
 * The merchant send writes the status, the revision, the frozen snapshot and
 * the publication intent of the revision in one module transaction. The
 * worker publisher of this module sends the pending intents to the
 * `quote-documents` topic, with the same outbox statements as the
 * publication module (`outbox-store.ts`).
 */
class QuoteModuleService extends MedusaService({
  Quote,
  Message,
  QuoteRevision,
}) {
  protected readonly publisherHost_: PublicationPublisherHost;
  protected readonly storage_: CloudStorageConfig | undefined;
  protected documents_: QuoteDocumentReader | undefined;
  /** Medusa calls these hooks when the application starts and stops. */
  readonly __hooks: NonNullable<IModuleService["__hooks"]>;

  constructor(
    container: Record<string, unknown>,
    options: QuoteModuleOptions = {}
  ) {
    super(...arguments);
    this.storage_ = options.storage;
    this.publisherHost_ = new PublicationPublisherHost({
      table: "quote_revision",
      store: this,
      logger: container.logger as PublisherLogger,
      config: options.publisher,
    });
    this.__hooks = {
      onApplicationStart: () => this.publisherHost_.start(),
      onApplicationPrepareShutdown: () => this.publisherHost_.stop(),
      onApplicationShutdown: () => this.publisherHost_.stop(),
    };
  }

  /**
   * The reader of the private quote documents, or undefined when the
   * environment names no documents bucket. The client starts at the first
   * use.
   */
  get documents(): QuoteDocumentReader | undefined {
    const bucket = this.storage_?.buckets.quoteDocuments;
    if (!bucket) {
      return undefined;
    }
    this.documents_ ??= new QuoteDocumentReader(
      new CloudStorageBucket(createCloudStorageClient(this.storage_!.client), bucket)
    );
    return this.documents_;
  }

  /** The quote document publisher of this process, when one is enabled. */
  get publisher(): PublicationPublisher | undefined {
    return this.publisherHost_.publisher;
  }

  /**
   * Record the snapshot that a merchant preview shows and return the edit
   * version of that content. The version grows by one each time a preview
   * sees a snapshot with another hash than the stored one, so a version
   * names one reviewed content. Call it under the draft order lock.
   */
  @InjectManager()
  async observeQuoteEdit(
    quoteId: string,
    snapshot: QuoteDocumentSnapshot,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ObservedQuoteEdit> {
    return this.observeQuoteEdit_(quoteId, snapshot, sharedContext);
  }

  @InjectTransactionManager()
  protected async observeQuoteEdit_(
    quoteId: string,
    snapshot: QuoteDocumentSnapshot,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ObservedQuoteEdit> {
    const id = requireQuoteId(quoteId);
    const hash = quoteSnapshotHash(assertQuoteDocumentSnapshot(snapshot));
    const manager = sharedContext.transactionManager!;
    const [changed]: { edit_version: number }[] = await manager.execute(
      `UPDATE "quote" SET
         "edit_version" = "edit_version" + 1,
         "edit_fingerprint" = ?
       WHERE "id" = ? AND "deleted_at" IS NULL
         AND "edit_fingerprint" IS DISTINCT FROM ?
       RETURNING "edit_version"`,
      [hash, id, hash]
    );
    if (changed) {
      return { edit_version: changed.edit_version, snapshot_hash: hash };
    }
    const [current]: { edit_version: number }[] = await manager.execute(
      `SELECT "edit_version" FROM "quote" WHERE "id" = ? AND "deleted_at" IS NULL`,
      [id]
    );
    if (!current) {
      throw notFound(id);
    }
    return { edit_version: current.edit_version, snapshot_hash: hash };
  }

  /**
   * Send a quote: in one transaction, check the transition and the reviewed
   * edit version, allocate the next revision, set `pending_customer` and
   * store the frozen snapshot with its publication intent.
   *
   * | Quote status                          | Result                                        |
   * | ------------------------------------- | --------------------------------------------- |
   * | `pending_merchant`, `customer_rejected` | A new revision, or `CONFLICT` for a stale edit version |
   * | `pending_customer`, same edit version as the last revision | The last revision again, with no write |
   * | Any other status or edit version      | `NOT_ALLOWED`                                 |
   *
   * The envelope size is checked before the first write. A message larger
   * than 128 KiB fails with `INVALID_DATA`, and nothing is written. The quote
   * row stays locked until the commit, so concurrent sends of one quote run
   * one after the other.
   */
  @InjectManager()
  @EmitEvents()
  async sendQuoteRevision(
    input: SendQuoteRevisionInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<SendQuoteRevisionResult> {
    return this.sendQuoteRevision_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async sendQuoteRevision_(
    input: SendQuoteRevisionInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<SendQuoteRevisionResult> {
    const quoteId = requireQuoteId(input.quote_id);
    const editVersion = requireEditVersion(input.edit_version);
    const snapshot = assertQuoteDocumentSnapshot(input.snapshot);
    const manager = sharedContext.transactionManager!;

    const [quote]: QuoteRow[] = await manager.execute(
      `SELECT "id", "status", "edit_version", "edit_fingerprint"
       FROM "quote" WHERE "id" = ? AND "deleted_at" IS NULL
       FOR UPDATE`,
      [quoteId]
    );
    if (!quote) {
      throw notFound(quoteId);
    }
    const [latest]: RevisionRow[] = await manager.execute(
      `SELECT ${REVISION_COLUMNS} FROM "quote_revision"
       WHERE "quote_id" = ? ORDER BY "revision" DESC LIMIT 1`,
      [quoteId]
    );

    // A repeated request for a send that committed returns that revision.
    if (
      quote.status === "pending_customer" &&
      latest &&
      latest.edit_version === editVersion
    ) {
      return { ...toRevision(latest), created: false };
    }
    if (!(QUOTE_SENDABLE_STATUSES as readonly string[]).includes(quote.status)) {
      throw new MedusaError(
        MedusaError.Types.NOT_ALLOWED,
        `Cannot send quote when quote status is ${quote.status}`
      );
    }
    const snapshotHash = quoteSnapshotHash(snapshot);
    if (
      editVersion !== quote.edit_version ||
      snapshotHash !== quote.edit_fingerprint
    ) {
      throw new MedusaError(MedusaError.Types.CONFLICT, QUOTE_CHANGED_MESSAGE);
    }

    const revision = (latest?.revision ?? 0) + 1;
    const [{ now }]: { now: Date }[] = await manager.execute(
      `SELECT now() AS "now"`
    );
    const sentAt = new Date(now);
    let intent: ReturnType<typeof quoteDocumentRequestedIntent>;
    try {
      intent = quoteDocumentRequestedIntent({
        quote_id: quoteId,
        revision,
        snapshot,
        sent_at: sentAt,
      });
    } catch (error) {
      const size = measurePublicationEnvelope({
        version: PUBLICATION_ENVELOPE_VERSION,
        event_id: quoteDocumentRequestedEventId(quoteId, revision),
        kind: PublicationKind.QUOTE_DOCUMENT_REQUESTED,
        quote_id: quoteId,
        revision,
        snapshot,
        occurred_at: sentAt.toISOString(),
      } satisfies QuoteDocumentRequestedEnvelope);
      if (size.fits) {
        throw error;
      }
      throw new MedusaError(
        MedusaError.Types.INVALID_DATA,
        `The quote is too large to send. Its document request is ${size.bytes} bytes, and the limit is ${PUBLICATION_MESSAGE_MAX_BYTES} bytes. Remove lines and send the quote again.`
      );
    }

    await manager.execute(
      `UPDATE "quote" SET "status" = 'pending_customer', "updated_at" = now()
       WHERE "id" = ?`,
      [quoteId]
    );
    const [row]: RevisionRow[] = await manager.execute(
      `INSERT INTO "quote_revision" ("id", "quote_id", "revision",
         "from_status", "edit_version", "snapshot", "snapshot_hash",
         "event_id", "topic", "kind", "envelope", "status", "created_at",
         "updated_at")
       VALUES (?, ?, ?, ?, ?, CAST(? AS jsonb), ?, ?, ?, ?, CAST(? AS jsonb),
         'pending', ?, ?)
       RETURNING ${REVISION_COLUMNS}`,
      [
        generateEntityId(undefined, "qrev"),
        quoteId,
        revision,
        quote.status,
        editVersion,
        JSON.stringify(snapshot),
        snapshotHash,
        intent.event_id,
        PublicationTopic.QUOTE_DOCUMENTS,
        intent.kind,
        JSON.stringify(intent.envelope),
        sentAt,
        sentAt,
      ]
    );
    quoteUpdated({ data: { id: quoteId }, sharedContext });
    return { ...toRevision(row), created: true };
  }

  /**
   * Check that the draft of a quote still has the content of its last sent
   * revision (issue #147). The buyer accept calls it under the draft order
   * lock, before any write, so a buyer confirms only the content that the
   * merchant sent. A changed draft fails with `CONFLICT`. A quote with no
   * revision (sent before task Q1) passes.
   */
  @InjectManager()
  async assertQuoteSentSnapshot(
    quoteId: string,
    snapshot: QuoteDocumentSnapshot,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<void> {
    const id = requireQuoteId(quoteId);
    const hash = quoteSnapshotHash(assertQuoteDocumentSnapshot(snapshot));
    const manager = sharedContext.manager!;
    const [latest]: { snapshot_hash: string }[] = await manager.execute(
      `SELECT "snapshot_hash" FROM "quote_revision"
       WHERE "quote_id" = ? ORDER BY "revision" DESC LIMIT 1`,
      [id]
    );
    if (latest && latest.snapshot_hash !== hash) {
      throw new MedusaError(
        MedusaError.Types.CONFLICT,
        QUOTE_CHANGED_AFTER_SEND_MESSAGE
      );
    }
  }

  /**
   * Undo a send whose workflow failed after the commit: delete the revision
   * and restore the earlier quote status, in one transaction. Only a revision
   * that no publisher claimed yet is deleted, because a claimed intent can
   * already be on its topic. The method returns false and changes nothing
   * for a claimed or missing revision, and then the send stays committed.
   */
  @InjectManager()
  @EmitEvents()
  async revertQuoteRevision(
    input: RevertQuoteRevisionInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.revertQuoteRevision_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async revertQuoteRevision_(
    input: RevertQuoteRevisionInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    const manager = sharedContext.transactionManager!;
    const deleted: { id: string }[] = await manager.execute(
      `DELETE FROM "quote_revision"
       WHERE "id" = ? AND "quote_id" = ? AND "status" = 'pending'
         AND "attempts" = 0 AND "claimed_by" IS NULL
       RETURNING "id"`,
      [input.id, input.quote_id]
    );
    if (!deleted.length) {
      return false;
    }
    const restored: { id: string }[] = await manager.execute(
      `UPDATE "quote" SET "status" = ?, "updated_at" = now()
       WHERE "id" = ? AND "status" = 'pending_customer'
       RETURNING "id"`,
      [input.from_status, input.quote_id]
    );
    if (restored.length) {
      quoteUpdated({ data: { id: input.quote_id }, sharedContext });
    }
    return true;
  }

  /* Outbox store of the quote document publisher. See `outbox-store.ts`. */

  @InjectManager()
  async claimPublicationIntents(
    input: ClaimPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ClaimedPublicationIntent[]> {
    return this.claimPublicationIntents_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async claimPublicationIntents_(
    input: ClaimPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ClaimedPublicationIntent[]> {
    return claimOutboxRows(
      sharedContext.transactionManager!,
      "quote_revision",
      input
    );
  }

  @InjectManager()
  async markPublicationIntentPublished(
    id: string,
    messageId: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.markPublicationIntentPublished_(id, messageId, sharedContext);
  }

  @InjectTransactionManager()
  protected async markPublicationIntentPublished_(
    id: string,
    messageId: string,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return markOutboxRowPublished(
      sharedContext.transactionManager!,
      "quote_revision",
      id,
      messageId
    );
  }

  @InjectManager()
  async schedulePublicationIntentRetry(
    id: string,
    input: { owner: string; delayMs: number; error: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.schedulePublicationIntentRetry_(id, input, sharedContext);
  }

  @InjectTransactionManager()
  protected async schedulePublicationIntentRetry_(
    id: string,
    input: { owner: string; delayMs: number; error: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return scheduleOutboxRowRetry(
      sharedContext.transactionManager!,
      "quote_revision",
      id,
      input
    );
  }

  @InjectManager()
  async failPublicationIntent(
    id: string,
    input: { owner: string; reason: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return this.failPublicationIntent_(id, input, sharedContext);
  }

  @InjectTransactionManager()
  protected async failPublicationIntent_(
    id: string,
    input: { owner: string; reason: string },
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<boolean> {
    return failOutboxRow(
      sharedContext.transactionManager!,
      "quote_revision",
      id,
      input
    );
  }

  /** Operator replay of quote document requests. See `replayOutboxRows`. */
  @InjectManager()
  async replayPublicationIntents(
    input: ReplayPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ReplayedPublicationIntents> {
    return this.replayPublicationIntents_(input, sharedContext);
  }

  @InjectTransactionManager()
  protected async replayPublicationIntents_(
    input: ReplayPublicationIntentsInput,
    @MedusaContext() sharedContext: Context<EntityManager> = {}
  ): Promise<ReplayedPublicationIntents> {
    return replayOutboxRows(
      sharedContext.transactionManager!,
      "quote_revision",
      input
    );
  }
}

export default QuoteModuleService;
