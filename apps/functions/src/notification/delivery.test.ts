import { describe, expect, it } from "vitest";
import {
  Fault,
  FaultyTransport,
  SimulatedProvider,
  TransportTimeoutError,
  type FaultRule,
} from "../../test/email-adapters.ts";
import { attributesOf, pubSubCloudEvent, validFixture } from "../../test/fixtures.ts";
import { InMemoryObjectStore } from "../../test/object-store.ts";
import type {
  ApprovalRequestedEnvelope,
  Envelope,
  OrderPlacedEnvelope,
} from "../shared/contract.ts";
import {
  PermanentEventError,
  RetryableDeliveryError,
  type TriggerLogEntry,
} from "../shared/trigger.ts";
import {
  BOUNCE_TEST_DESTINATION,
  CaptureTransport,
  MAX_TIMELINE_EVENTS,
  notificationStores,
  type DeliveryReceipt,
  type NotificationStores,
} from "./capture.ts";
import { MAX_RECEIPT_WRITES } from "./delivery.ts";
import {
  classifySendError,
  PermanentSendError,
  SAME_KEY_RETRY_MS,
  SEND_KEY_WINDOW_MS,
  type DestinationPolicy,
  type EmailAdapter,
} from "./email.ts";
import { deriveSendKey, SEND_KEY } from "./send-key.ts";
import { createNotificationTrigger } from "./trigger.ts";

const T0 = Date.parse("2026-11-30T10:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const approval = validFixture("approval-requested").envelope as ApprovalRequestedEnvelope;
const secondAdmin = validFixture("approval-requested-second-admin")
  .envelope as ApprovalRequestedEnvelope;
const order = validFixture("order-placed").envelope as OrderPlacedEnvelope;

type Notification = ApprovalRequestedEnvelope | OrderPlacedEnvelope;

const sendKeyOf = (envelope: Notification) =>
  deriveSendKey(envelope.business_event_id, envelope.recipient.id);

/**
 * A notification trigger with a clock that the test moves. Each delivery
 * has a fresh publish time, as a republish from the worker has.
 */
const setup = (
  options: {
    transport?: (stores: NotificationStores, now: () => number) => EmailAdapter;
    destination?: DestinationPolicy;
    bucket?: InMemoryObjectStore;
  } = {}
) => {
  const bucket = options.bucket ?? new InMemoryObjectStore("b2b-notifications");
  const clock = { now: T0 };
  const now = () => clock.now;
  const capture = notificationStores(bucket, { destination: options.destination });
  const stores: NotificationStores = {
    ...capture,
    transport: options.transport ? options.transport(capture, now) : capture.transport,
  };
  const logs: TriggerLogEntry[] = [];
  const trigger = createNotificationTrigger(stores, { logger: (entry) => logs.push(entry), now });
  let messageCount = 0;
  const deliver = (envelope: Envelope, messageId = `m${(messageCount += 1)}`) =>
    trigger.handle(
      pubSubCloudEvent({
        data: Buffer.from(JSON.stringify(envelope), "utf8"),
        attributes: attributesOf(envelope),
        messageId,
        publishTime: new Date(clock.now),
      })
    );
  const receiptOf = (envelope: Notification): DeliveryReceipt | undefined => {
    const data = bucket.content(capture.receipts.receiptKey(sendKeyOf(envelope)));
    return data ? (JSON.parse(data.toString("utf8")) as DeliveryReceipt) : undefined;
  };
  const messageKeys = () => bucket.keys().filter((key) => key.includes("/messages/"));
  return { bucket, clock, stores, capture, logs, deliver, receiptOf, messageKeys };
};

const at = (offsetMs: number) => new Date(T0 + offsetMs).toISOString();

describe("send key", () => {
  it("has the versioned fixed-length form and names no ID", () => {
    const key = sendKeyOf(order);
    expect(key).toMatch(SEND_KEY);
    expect(key).toHaveLength(69);
    expect(key).not.toContain(order.order_id);
    expect(key).not.toContain(order.recipient.id);
  });

  it("is stable for each redelivery and republish of one envelope", () => {
    const republished = structuredClone(order);
    republished.occurred_at = "2026-12-24T00:00:00.000Z";
    expect(sendKeyOf(republished)).toBe(sendKeyOf(order));
    // A pinned value: a change of the rule would send each old event again.
    expect(sendKeyOf(order)).toBe(
      "ntf1-5924d0f4c6bfc72a653f58d11b58934b53dae43dd7f0f63d9e8106b5c1679026"
    );
  });

  it("differs for each recipient of one business event and for each business event", () => {
    expect(approval.business_event_id).toBe(secondAdmin.business_event_id);
    expect(sendKeyOf(approval)).not.toBe(sendKeyOf(secondAdmin));
    expect(deriveSendKey("order-order_a-placed", "cus_1")).not.toBe(
      deriveSendKey("order-order_b-placed", "cus_1")
    );
  });

  it("keeps the two IDs apart, also when their joined event IDs are equal", () => {
    // Both pairs give the event ID `a-to-b-to-c`.
    expect(`${"a-to-b"}-to-${"c"}`).toBe(`${"a"}-to-${"b-to-c"}`);
    expect(deriveSendKey("a-to-b", "c")).not.toBe(deriveSendKey("a", "b-to-c"));
  });

  it("does not depend on the address or the content of the envelope", () => {
    const changed = structuredClone(order);
    changed.recipient.email = "someone-else@example.test";
    changed.content.total = "7";
    expect(sendKeyOf(changed)).toBe(sendKeyOf(order));
  });
});

describe("send outcome classification", () => {
  it("classifies a refusal as terminal with a redacted detail", () => {
    expect(
      classifySendError(new PermanentSendError("RECIPIENT_REJECTED", "bounce for buyer@example.test"))
    ).toEqual({ outcome: "refused", code: "RECIPIENT_REJECTED", detail: "bounce for <email>" });
    expect(classifySendError(new PermanentSendError("bad code", "x"))).toEqual(
      expect.objectContaining({ outcome: "refused", code: "SEND_REFUSED" })
    );
  });

  it("classifies a function conflict as terminal without a refusal", () => {
    expect(classifySendError(new PermanentEventError("CAPTURE_CONFLICT", "x"))).toEqual({
      outcome: "terminal",
      code: "CAPTURE_CONFLICT",
    });
  });

  it("classifies a timeout and any other error as ambiguous", () => {
    expect(classifySendError(new TransportTimeoutError())).toEqual({
      outcome: "ambiguous",
      code: "TRANSPORT_TIMEOUT",
    });
    expect(classifySendError(Object.assign(new Error("x"), { code: 503 }))).toEqual({
      outcome: "ambiguous",
      code: "SEND_FAILED",
    });
    expect(classifySendError("socket hang up")).toEqual({ outcome: "ambiguous", code: "SEND_FAILED" });
  });

  it("keeps the retry window inside the 24-hour key window of a provider", () => {
    expect(SEND_KEY_WINDOW_MS).toBe(24 * HOUR);
    expect(SAME_KEY_RETRY_MS).toBe(23 * HOUR);
  });
});

describe("delivery receipts with a provider that keeps keys for 24 hours", () => {
  const withProvider = (rules: FaultRule[] = []) => {
    let provider!: SimulatedProvider;
    let faulty!: FaultyTransport;
    const context = setup({
      transport: (_stores, now) => {
        provider = new SimulatedProvider(now);
        faulty = new FaultyTransport(provider, rules);
        return faulty;
      },
    });
    return { ...context, provider, faulty };
  };

  it("delivers again after the window when a send reuses an old key: the reason to reconcile", async () => {
    const clock = { now: T0 };
    const provider = new SimulatedProvider(() => clock.now);
    const email = {
      deliveryKey: sendKeyOf(order),
      to: "delivered@notifications.test",
      destinationMode: "test" as const,
      subject: "s",
      text: "t",
      intendedRecipient: order.recipient,
      references: {
        event_id: order.event_id,
        business_event_id: order.business_event_id,
        kind: order.kind,
        template: order.template,
      },
    };
    const first = await provider.send(email);
    clock.now += 23 * HOUR;
    expect(await provider.send(email)).toEqual(first);
    clock.now += 2 * HOUR;
    expect(await provider.send(email)).not.toEqual(first);
    expect(provider.deliveries).toHaveLength(2);
  });

  it("retries with the same key after a timeout after acceptance and delivers once", async () => {
    const { deliver, provider, faulty, receiptOf, clock, logs } = withProvider([
      { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect(logs.at(-1)).toEqual(
      expect.objectContaining({ outcome: "retry", reason: expect.stringMatching(/^TRANSPORT_TIMEOUT: /) })
    );
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({ state: "sending", attempts: 1 })
    );
    expect(provider.deliveries).toHaveLength(1);

    clock.now += 5 * 60 * 1000;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(provider.deliveries).toHaveLength(1);
    expect(faulty.calls.map(({ call, key }) => [call, key])).toEqual([
      ["send", sendKeyOf(order)],
      ["send", sendKeyOf(order)],
    ]);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 2,
        window_started_at: at(0),
        transport: "simulated",
        transport_message_id: provider.deliveries[0]!.id,
        accepted_at: at(5 * 60 * 1000),
        timeline: [
          { at: at(0), event: "attempt", attempt: 1 },
          { at: at(5 * 60 * 1000), event: "attempt", attempt: 2 },
          { at: at(5 * 60 * 1000), event: "accepted" },
        ],
      })
    );
  });

  it("sends nothing for a redelivery or a replay of an accepted message", async () => {
    const { deliver, provider, faulty, receiptOf, clock } = withProvider();
    expect((await deliver(order, "m1")).outcome).toBe("processed");
    const receipt = receiptOf(order);
    expect((await deliver(order, "m1")).outcome).toBe("processed");
    clock.now += 30 * 24 * HOUR;
    expect((await deliver(order, "m2")).outcome).toBe("processed");
    expect(faulty.calls.filter(({ call }) => call === "send")).toHaveLength(1);
    expect(faulty.calls.filter(({ call }) => call === "lookup")).toHaveLength(0);
    expect(provider.deliveries).toHaveLength(1);
    expect(receiptOf(order)).toEqual(receipt);
  });

  it("retries within the window with the same key, up to the 23-hour retry bound", async () => {
    const { deliver, provider, faulty, receiptOf, clock } = withProvider([
      { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    clock.now += SAME_KEY_RETRY_MS - 1;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(faulty.calls.map(({ call }) => call)).toEqual(["send", "send"]);
    expect(provider.deliveries).toHaveLength(1);
    expect(receiptOf(order)?.state).toBe("accepted");
  });

  it("reconciles an ambiguous send older than the window and accepts the provider's record without a second send", async () => {
    const { deliver, provider, faulty, receiptOf, clock } = withProvider([
      { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    // The worker republishes the event a day later.
    clock.now += 25 * HOUR;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(faulty.calls.map(({ call }) => call)).toEqual(["send", "lookup"]);
    expect(provider.deliveries).toHaveLength(1);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 1,
        transport_message_id: provider.deliveries[0]!.id,
        timeline: [
          { at: at(0), event: "attempt", attempt: 1 },
          { at: at(25 * HOUR), event: "reconciled", result: "accepted" },
          { at: at(25 * HOUR), event: "accepted" },
        ],
      })
    );
  });

  it("reconciles an ambiguous send older than the window that the provider never accepted, then sends in a new window", async () => {
    const { deliver, provider, faulty, receiptOf, clock } = withProvider([
      { event_id: order.event_id, fault: Fault.TIMEOUT_BEFORE_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    clock.now += SAME_KEY_RETRY_MS;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(faulty.calls.map(({ call }) => call)).toEqual(["send", "lookup", "send"]);
    expect(provider.deliveries).toHaveLength(1);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 2,
        window_started_at: at(SAME_KEY_RETRY_MS),
        timeline: [
          { at: at(0), event: "attempt", attempt: 1 },
          { at: at(SAME_KEY_RETRY_MS), event: "reconciled", result: "not_found" },
          { at: at(SAME_KEY_RETRY_MS), event: "attempt", attempt: 2 },
          { at: at(SAME_KEY_RETRY_MS), event: "accepted" },
        ],
      })
    );
  });

  it("records a refusal as a distinct terminal outcome and never retries it", async () => {
    const { deliver, provider, faulty, receiptOf, bucket, clock, logs } = withProvider();
    provider.refuse("delivered@notifications.test");
    expect(await deliver(order, "r1")).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "RECIPIENT_REJECTED",
        reason: "RECIPIENT_REJECTED: the provider refused <email>",
      })
    );
    expect(logs.at(-1)).toEqual(expect.objectContaining({ outcome: "rejected", terminal: true }));
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({
        state: "failed",
        attempts: 1,
        failure: { code: "RECIPIENT_REJECTED", detail: "the provider refused <email>" },
        failed_at: at(0),
        timeline: [
          { at: at(0), event: "attempt", attempt: 1 },
          { at: at(0), event: "failed", code: "RECIPIENT_REJECTED" },
        ],
      })
    );
    expect(receiptOf(order)).not.toHaveProperty("transport_message_id");
    expect(bucket.keys()).toContain("notifications/rejections/notification/r1.json");

    // A redelivery and a later replay get the same outcome without a send.
    clock.now += 30 * HOUR;
    for (const id of ["r1", "r2"]) {
      expect(await deliver(order, id)).toEqual(
        expect.objectContaining({ outcome: "rejected", code: "RECIPIENT_REJECTED" })
      );
    }
    expect(faulty.calls.map(({ call }) => call)).toEqual(["send"]);
    expect(provider.deliveries).toHaveLength(0);
  });

  it("keeps one receipt for each recipient of one business event", async () => {
    const { deliver, provider, receiptOf } = withProvider();
    await deliver(approval);
    await deliver(secondAdmin);
    expect(provider.deliveries.map(({ key }) => key)).toEqual([
      sendKeyOf(approval),
      sendKeyOf(secondAdmin),
    ]);
    expect(receiptOf(approval)?.recipient.id).toBe("cus_n1fixture01");
    expect(receiptOf(secondAdmin)?.recipient.id).toBe("cus_n1fixture02");
  });

  it("keeps the first and the latest events of a long timeline", async () => {
    const { deliver, receiptOf, clock } = withProvider([
      { event_id: order.event_id, fault: Fault.TIMEOUT_BEFORE_ACCEPTANCE, times: 80 },
    ]);
    for (let attempt = 0; attempt < 80; attempt += 1) {
      clock.now += 1000;
      await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    }
    clock.now += 1000;
    expect((await deliver(order)).outcome).toBe("processed");
    const receipt = receiptOf(order)!;
    expect(receipt.attempts).toBe(81);
    expect(receipt.timeline).toHaveLength(MAX_TIMELINE_EVENTS);
    expect(receipt.timeline[0]).toEqual({ at: at(1000), event: "attempt", attempt: 1 });
    expect(receipt.timeline.at(-2)).toEqual(expect.objectContaining({ event: "attempt", attempt: 81 }));
    expect(receipt.timeline.at(-1)).toEqual(expect.objectContaining({ event: "accepted" }));
  });
});

describe("delivery receipts with the capture transport", () => {
  const withFaults = (rules: FaultRule[], destination?: DestinationPolicy) => {
    let faulty!: FaultyTransport;
    const context = setup({
      destination,
      transport: (stores) => (faulty = new FaultyTransport(stores.transport, rules)),
    });
    return { ...context, faulty };
  };

  it("captures one message after a timeout after acceptance and keeps the first generation", async () => {
    const { deliver, bucket, capture, receiptOf, messageKeys, clock } = withFaults([
      { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    const key = capture.transport.messageKey(sendKeyOf(order));
    const generation = bucket.objects.get(key)!.generation;
    clock.now += 1000;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(messageKeys()).toEqual([key]);
    expect(bucket.objects.get(key)!.generation).toBe(generation);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 2,
        transport: "capture",
        transport_message_id: `${key}#${generation}`,
      })
    );
  });

  it("reconciles an older ambiguous capture from the transport's record", async () => {
    const { deliver, bucket, capture, faulty, receiptOf, messageKeys, clock } = withFaults([
      { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    const key = capture.transport.messageKey(sendKeyOf(order));
    const generation = bucket.objects.get(key)!.generation;
    clock.now += 48 * HOUR;
    expect((await deliver(order)).outcome).toBe("processed");
    expect(faulty.calls.map(({ call }) => call)).toEqual(["send", "lookup"]);
    expect(messageKeys()).toEqual([key]);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({ state: "accepted", transport_message_id: `${key}#${generation}` })
    );
  });

  it("refuses a reconciliation whose captured message has other content", async () => {
    const { deliver, bucket, capture, receiptOf, clock } = withFaults([
      { event_id: order.event_id, fault: Fault.TIMEOUT_BEFORE_ACCEPTANCE, times: 1 },
    ]);
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    bucket.put(capture.transport.messageKey(sendKeyOf(order)), Buffer.from("{}"), {
      contentType: "application/json",
    });
    clock.now += 25 * HOUR;
    expect(await deliver(order)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "CAPTURE_CONFLICT" })
    );
    expect(receiptOf(order)?.state).toBe("sending");
  });

  it("refuses the bounce test address with a failed receipt and captures nothing", async () => {
    const { deliver, receiptOf, messageKeys, bucket } = setup({
      destination: { mode: "test", testDestination: BOUNCE_TEST_DESTINATION },
    });
    expect(await deliver(order, "b1")).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "RECIPIENT_REJECTED",
        reason: "RECIPIENT_REJECTED: the transport refused the recipient address of the message",
      })
    );
    expect(messageKeys()).toEqual([]);
    expect(receiptOf(order)).toEqual(
      expect.objectContaining({ state: "failed", failure: expect.objectContaining({ code: "RECIPIENT_REJECTED" }) })
    );
    expect(bucket.keys()).toContain("notifications/rejections/notification/b1.json");
  });

  it("refuses a resolved bounce address in recipient mode", async () => {
    const { deliver, messageKeys } = setup({ destination: { mode: "recipient" } });
    const bounced = structuredClone(order);
    bounced.recipient.email = "Bounced@Notifications.test";
    expect((await deliver(bounced)).outcome).toBe("rejected");
    expect(messageKeys()).toEqual([]);
  });

  it("captures one message for concurrent deliveries of one envelope", async () => {
    const { deliver, receiptOf, messageKeys, bucket } = setup();
    const outcomes = await Promise.allSettled(
      Array.from({ length: 6 }, (_, index) => deliver(order, `c${index}`))
    );
    // A delivery that loses every race asks for a retry, and its retry finds the accepted receipt.
    for (const outcome of outcomes) {
      if (outcome.status === "fulfilled") expect(outcome.value.outcome).toBe("processed");
      else expect(outcome.reason).toBeInstanceOf(RetryableDeliveryError);
    }
    expect((await deliver(order, "c9")).outcome).toBe("processed");
    expect(messageKeys()).toHaveLength(1);
    expect(receiptOf(order)?.state).toBe("accepted");
    expect(bucket.keys().filter((key) => key.includes("/receipts/"))).toHaveLength(1);
  });

  it("asks for a retry when the receipt changes on every write", async () => {
    const { deliver, bucket, capture } = setup();
    const key = capture.receipts.receiptKey(sendKeyOf(order));
    const replace = bucket.replaceObject.bind(bucket);
    let writes = 0;
    bucket.replaceObject = async (name, generation, data, options) => {
      if (name === key) {
        writes += 1;
        // Another delivery writes first each time.
        const current = bucket.objects.get(name)!;
        await replace(name, current.generation, bucket.content(name)!, options);
      }
      return replace(name, generation, data, options);
    };
    await expect(deliver(order)).rejects.toThrow(/RECEIPT_CONTENDED/);
    expect(writes).toBe(MAX_RECEIPT_WRITES);
  });

  it("asks for a retry when the receipt store fails after the capture", async () => {
    const { deliver, bucket, receiptOf, messageKeys } = setup();
    bucket.fail("replaceObject", Object.assign(new Error("connect ECONNREFUSED"), { code: 503 }));
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect(receiptOf(order)?.state).toBe("sending");
    expect((await deliver(order)).outcome).toBe("processed");
    expect(messageKeys()).toHaveLength(1);
    expect(receiptOf(order)?.state).toBe("accepted");
  });
});

describe("receipt redaction", () => {
  const secrets = (envelope: Notification) => [
    envelope.recipient.email,
    "delivered@notifications.test",
    BOUNCE_TEST_DESTINATION,
    "Fixture Company",
    "Total",
    "#1001",
    "Approval requested",
    "confirmed",
  ];

  it("keeps addresses, subjects and text out of each receipt state", async () => {
    const accepted = setup();
    await accepted.deliver(approval);
    const sending = setup({
      transport: (stores) =>
        new FaultyTransport(stores.transport, [
          { event_id: order.event_id, fault: Fault.TIMEOUT_AFTER_ACCEPTANCE, times: 1 },
        ]),
    });
    await expect(sending.deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    const refused = setup({ destination: { mode: "recipient" } });
    const bounced = structuredClone(order);
    bounced.recipient.email = BOUNCE_TEST_DESTINATION;
    await refused.deliver(bounced);
    const provider = setup({
      transport: () => ({
        transport: "failing",
        send: async (email) => {
          throw new PermanentSendError("RECIPIENT_REJECTED", `refused ${email.to}: ${email.subject}`);
        },
        lookup: async () => undefined,
      }),
    });
    await provider.deliver(order);

    const receipts: [DeliveryReceipt | undefined, Notification][] = [
      [accepted.receiptOf(approval), approval],
      [sending.receiptOf(order), order],
      [refused.receiptOf(bounced), bounced],
      [provider.receiptOf(order), order],
    ];
    expect(receipts.map(([receipt]) => receipt?.state)).toEqual([
      "accepted",
      "sending",
      "failed",
      "failed",
    ]);
    for (const [receipt, envelope] of receipts) {
      const text = JSON.stringify(receipt);
      for (const secret of secrets(envelope)) {
        expect(text).not.toContain(secret);
      }
      expect(text).not.toMatch(/@/);
    }
    // The refusal echoed the address and the subject. The receipt keeps neither.
    expect(provider.receiptOf(order)?.failure?.detail).toBe("refused <email>: <message>");
  });

  it("stores the receipt with the event ID metadata only", async () => {
    const { deliver, bucket, capture } = setup();
    await deliver(order);
    const receipt = bucket.objects.get(capture.receipts.receiptKey(sendKeyOf(order)))!;
    expect(receipt.metadata).toEqual({ event_id: order.event_id });
  });

  it("refuses a receipt object that is not a version 2 receipt of the key", async () => {
    const { deliver, bucket, capture } = setup();
    const key = capture.receipts.receiptKey(sendKeyOf(order));
    for (const content of [
      "not json",
      JSON.stringify({ version: 1, state: "accepted", delivery_key: sendKeyOf(order) }),
      JSON.stringify({ version: 2, state: "lost", delivery_key: sendKeyOf(order) }),
    ]) {
      bucket.put(key, Buffer.from(content), { contentType: "application/json" });
      expect(await deliver(order)).toEqual(
        expect.objectContaining({ outcome: "rejected", code: "RECEIPT_CONFLICT" })
      );
    }
  });

  it("names the capture transport in the stores", () => {
    expect(notificationStores(new InMemoryObjectStore("b")).transport).toBeInstanceOf(CaptureTransport);
  });
});
