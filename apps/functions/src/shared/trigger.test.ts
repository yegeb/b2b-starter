import { describe, expect, it, vi } from "vitest";
import {
  attributesOf,
  dataOf,
  messages,
  pubSubCloudEvent,
  validFixture,
} from "../../test/fixtures.ts";
import { Topic, type Envelope, type Topic as TopicName } from "./contract.ts";
import {
  InMemoryProcessedEventStore,
  InMemoryRejectionStore,
  type ProcessedEventStore,
} from "./stores.ts";
import {
  createPubSubTrigger,
  DEFAULT_MAX_EVENT_AGE_MS,
  PermanentEventError,
  RetryableDeliveryError,
  type EventHandler,
  type TriggerLogEntry,
} from "./trigger.ts";

const NOW = Date.parse("2026-11-30T10:00:00.000Z");

const setup = (
  options: {
    topic?: TopicName;
    handle?: EventHandler<Envelope>;
    receipts?: ProcessedEventStore;
    maxEventAgeMs?: number;
  } = {}
) => {
  const logs: TriggerLogEntry[] = [];
  const receipts = options.receipts ?? new InMemoryProcessedEventStore();
  const rejections = new InMemoryRejectionStore();
  const handle = vi.fn(options.handle ?? (async () => ({ provider_id: "p1" })));
  const trigger = createPubSubTrigger({
    name: "unit",
    topic: options.topic ?? Topic.NOTIFICATIONS,
    handle,
    receipts,
    rejections,
    logger: (entry) => logs.push(entry),
    now: () => NOW,
    ...(options.maxEventAgeMs ? { maxEventAgeMs: options.maxEventAgeMs } : {}),
  });
  return { trigger, handle, logs, rejections, receipts };
};

const delivery = (
  envelope: Envelope,
  overrides: { messageId?: string; publishTime?: Date } = {}
) =>
  pubSubCloudEvent({
    data: Buffer.from(JSON.stringify(envelope), "utf8"),
    attributes: attributesOf(envelope),
    messageId: overrides.messageId ?? "m1",
    publishTime: overrides.publishTime ?? new Date(NOW - 1_000),
  });

const order = validFixture("order-placed").envelope;

describe("createPubSubTrigger", () => {
  it("processes a valid message once and drops a republish of the same event ID", async () => {
    const { trigger, handle, logs, receipts } = setup();
    await expect(trigger.handle(delivery(order))).resolves.toEqual({
      outcome: "processed",
      eventId: order.event_id,
      messageId: "m1",
    });
    // The worker republished the row: a new message ID, the same event ID.
    await expect(
      trigger.handle(delivery(order, { messageId: "m2" }))
    ).resolves.toEqual({
      outcome: "duplicate",
      eventId: order.event_id,
      messageId: "m2",
    });
    expect(handle).toHaveBeenCalledTimes(1);
    expect(handle).toHaveBeenCalledWith(
      order,
      expect.objectContaining({ eventId: order.event_id, messageId: "m1" })
    );
    expect((receipts as InMemoryProcessedEventStore).receipts()).toEqual([
      {
        event_id: order.event_id,
        message_id: "m1",
        processed_at: new Date(NOW).toISOString(),
        result: { provider_id: "p1" },
      },
    ]);
    expect(logs.map((entry) => [entry.outcome, entry.severity])).toEqual([
      ["processed", "INFO"],
      ["duplicate", "INFO"],
    ]);
  });

  it.each(messages.rejected.map((fixture) => [fixture.name, fixture] as const))(
    "records the %s fixture as terminal and acknowledges it",
    async (_name, fixture) => {
      const { trigger, handle, logs, rejections } = setup({ topic: fixture.topic });
      const event = pubSubCloudEvent({
        data: dataOf(fixture),
        attributes: fixture.attributes,
        messageId: "m9",
      });
      const outcome = await trigger.handle(event);
      expect(outcome).toEqual(
        expect.objectContaining({ outcome: "rejected", code: fixture.code })
      );
      expect(handle).not.toHaveBeenCalled();
      const [record] = rejections.records;
      expect(rejections.records).toHaveLength(1);
      expect(record).toEqual(
        expect.objectContaining({
          function: "unit",
          message_id: "m9",
          code: fixture.code,
          reason: expect.stringMatching(new RegExp(`^${fixture.code}: `)),
        })
      );
      const safeId = /^[A-Za-z0-9_-]+$/.test(fixture.attributes.event_id ?? "")
        ? fixture.attributes.event_id
        : undefined;
      expect(record?.event_id).toBe(safeId);
      expect(logs).toEqual([
        expect.objectContaining({
          severity: "ERROR",
          outcome: "rejected",
          terminal: true,
          code: fixture.code,
        }),
      ]);
      const text = JSON.stringify({ logs, records: rejections.records });
      for (const secret of fixture.must_not_log ?? []) {
        expect(text).not.toContain(secret);
      }
      // No log line or record holds the message data.
      expect(text).not.toContain(event.data.message.data);
    }
  );

  it("retries a transient handler error with a redacted reason and processes the redelivery", async () => {
    let calls = 0;
    const { trigger, logs, rejections } = setup({
      handle: async () => {
        calls += 1;
        if (calls < 3) {
          throw Object.assign(new Error("timeout sending to buyer@example.com"), {
            code: "PROVIDER_TIMEOUT",
          });
        }
      },
    });
    for (const attempt of [1, 2]) {
      const failure = await trigger.handle(delivery(order)).catch((error) => error);
      expect(failure).toBeInstanceOf(RetryableDeliveryError);
      expect(failure.message).toBe("PROVIDER_TIMEOUT: timeout sending to <email>");
      expect(logs[attempt - 1]).toEqual(
        expect.objectContaining({
          severity: "WARNING",
          outcome: "retry",
          terminal: false,
          event_id: order.event_id,
          reason: "PROVIDER_TIMEOUT: timeout sending to <email>",
        })
      );
    }
    await expect(trigger.handle(delivery(order))).resolves.toEqual(
      expect.objectContaining({ outcome: "processed" })
    );
    expect(calls).toBe(3);
    expect(rejections.records).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain("buyer@example.com");
  });

  it("records a permanent handler error once, releases the claim and acknowledges it", async () => {
    const { trigger, rejections, receipts } = setup({
      handle: async () => {
        throw new PermanentEventError(
          "RECIPIENT_REJECTED",
          "the provider rejected buyer@example.com"
        );
      },
    });
    await expect(trigger.handle(delivery(order))).resolves.toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "RECIPIENT_REJECTED",
        reason: "RECIPIENT_REJECTED: the provider rejected <email>",
      })
    );
    expect(rejections.records).toEqual([
      expect.objectContaining({
        event_id: order.event_id,
        code: "RECIPIENT_REJECTED",
      }),
    ]);
    // A later operator replay can process the event.
    await expect(
      receipts.claim(order.event_id, { token: "t", now: NOW, leaseMs: 1 })
    ).resolves.toEqual({ state: "claimed" });
  });

  it("asks for a redelivery while another delivery holds the claim", async () => {
    let release!: () => void;
    const { trigger, handle } = setup({
      handle: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    const first = trigger.handle(delivery(order, { messageId: "m1" }));
    await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(1));
    await expect(
      trigger.handle(delivery(order, { messageId: "m2" }))
    ).rejects.toThrow("IN_PROGRESS: another delivery holds the claim of this event");
    release();
    await expect(first).resolves.toEqual(
      expect.objectContaining({ outcome: "processed" })
    );
    await expect(
      trigger.handle(delivery(order, { messageId: "m2" }))
    ).resolves.toEqual(expect.objectContaining({ outcome: "duplicate" }));
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it("ends the retries of a message older than the age bound with a terminal record", async () => {
    const { trigger, handle, rejections } = setup({ maxEventAgeMs: 5_000 });
    const old = delivery(order, { publishTime: new Date(NOW - 5_001) });
    await expect(trigger.handle(old)).resolves.toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "EXPIRED",
        reason: "EXPIRED: the message is 5001 ms old. The bound is 5000 ms.",
      })
    );
    expect(handle).not.toHaveBeenCalled();
    expect(rejections.records).toEqual([
      expect.objectContaining({ event_id: order.event_id, code: "EXPIRED" }),
    ]);
    expect(DEFAULT_MAX_EVENT_AGE_MS).toBe(23 * 60 * 60 * 1000);
  });

  it("acknowledges an old redelivery of a processed event as a duplicate", async () => {
    const { trigger } = setup({ maxEventAgeMs: 5_000 });
    await trigger.handle(delivery(order));
    await expect(
      trigger.handle(delivery(order, { publishTime: new Date(NOW - 60_000) }))
    ).resolves.toEqual(expect.objectContaining({ outcome: "duplicate" }));
  });

  it("asks for a redelivery when a store fails", async () => {
    const failing: ProcessedEventStore = {
      claim: async () => {
        throw new Error("connect ECONNREFUSED password=hunter2");
      },
      complete: async () => true,
      release: async () => undefined,
    };
    const { trigger, handle } = setup({ receipts: failing });
    await expect(trigger.handle(delivery(order))).rejects.toThrow(
      "RECEIPT_STORE_ERROR: connect ECONNREFUSED password=<redacted>"
    );
    expect(handle).not.toHaveBeenCalled();

    const rejections = {
      record: async () => {
        throw new Error("disk full");
      },
    };
    const entries: TriggerLogEntry[] = [];
    const trigger2 = createPubSubTrigger({
      name: "unit",
      topic: Topic.NOTIFICATIONS,
      handle: async () => undefined,
      receipts: new InMemoryProcessedEventStore(),
      rejections,
      logger: (entry) => entries.push(entry),
    });
    const malformed = pubSubCloudEvent({ data: Buffer.from("{") });
    await expect(trigger2.handle(malformed)).rejects.toThrow(
      "REJECTION_NOT_RECORDED: disk full"
    );
    expect(entries).toEqual([
      expect.objectContaining({
        severity: "WARNING",
        outcome: "retry",
        terminal: false,
      }),
    ]);
  });

  it("rejects a quote document request on the notification trigger", async () => {
    const { trigger, handle } = setup();
    const quote = validFixture("quote-document-requested").envelope;
    await expect(trigger.handle(delivery(quote))).resolves.toEqual(
      expect.objectContaining({ outcome: "rejected", code: "WRONG_TOPIC" })
    );
    expect(handle).not.toHaveBeenCalled();
  });

  it("returns nothing from the registered function, so the framework answers 204", async () => {
    const { trigger } = setup();
    await expect(trigger.cloudEventFunction(delivery(order))).resolves.toBeUndefined();
  });

  it.each(["maxEventAgeMs", "claimLeaseMs"])("refuses a %s that is not a positive integer", (name) => {
    expect(() =>
      createPubSubTrigger({
        name: "unit",
        topic: Topic.NOTIFICATIONS,
        handle: async () => undefined,
        receipts: new InMemoryProcessedEventStore(),
        [name]: 0,
      })
    ).toThrow(`${name} must be a positive integer`);
  });
});
