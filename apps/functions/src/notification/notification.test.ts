import { describe, expect, it } from "vitest";
import {
  attributesOf,
  messages,
  notificationTemplates,
  pubSubCloudEvent,
  validFixture,
} from "../../test/fixtures.ts";
import { InMemoryObjectStore } from "../../test/object-store.ts";
import { CloudStorageConfigError } from "../shared/cloud-storage.ts";
import {
  TemplateType,
  type ApprovalRequestedEnvelope,
  type Envelope,
  type OrderPlacedEnvelope,
} from "../shared/contract.ts";
import { RetryableDeliveryError, type TriggerLogEntry } from "../shared/trigger.ts";
import {
  CaptureTransport,
  contentDigest,
  DEFAULT_TEST_DESTINATION,
  notificationStores,
  notificationStoresFromEnvironment,
  NotificationConfigError,
  parseCapturePrefix,
  parseDestinationPolicy,
  type CapturedMessage,
  type DeliveryReceipt,
} from "./capture.ts";
import { checkContent, CONTENT_SCHEMAS, oneLine } from "./content.ts";
import { DestinationMode, destinationOf, type DestinationPolicy } from "./email.ts";
import { placeholdersOf, renderTemplate } from "./render.ts";
import { findTemplate, NOTIFICATION_TEMPLATES } from "./templates.ts";
import { deriveSendKey } from "./send-key.ts";
import { createNotificationTrigger } from "./trigger.ts";

const NOW = Date.parse("2026-11-30T10:00:00.000Z");

const approval = validFixture("approval-requested").envelope as ApprovalRequestedEnvelope;
const secondAdmin = validFixture("approval-requested-second-admin")
  .envelope as ApprovalRequestedEnvelope;
const order = validFixture("order-placed").envelope as OrderPlacedEnvelope;

const APPROVAL_SUBJECT = "Approval requested for a Fixture Company cart";
const APPROVAL_TEXT =
  "A cart of Fixture Company waits for your approval.\n" +
  "Items: 2\n" +
  "Total: 118 EUR\n" +
  "Review the request in the approvals page of your account.";
const ORDER_SUBJECT = "Order #1001 confirmed";
const ORDER_TEXT =
  "We received your order #1001.\n" +
  "Items: 2\n" +
  "Total: 118 EUR\n" +
  "You can follow the order in the orders page of your account.";

const withContent = <E extends ApprovalRequestedEnvelope | OrderPlacedEnvelope>(
  envelope: E,
  content: Record<string, unknown>
): E => ({ ...envelope, content: content as E["content"] });

const setup = (
  options: { prefix?: string; destination?: DestinationPolicy } = {},
  bucket = new InMemoryObjectStore("b2b-notifications")
) => {
  const logs: TriggerLogEntry[] = [];
  const stores = notificationStores(bucket, options);
  const trigger = createNotificationTrigger(stores, {
    logger: (entry) => logs.push(entry),
    now: () => NOW,
  });
  let messageCount = 0;
  const deliver = (envelope: Envelope, messageId = `m${(messageCount += 1)}`) =>
    trigger.handle(
      pubSubCloudEvent({
        data: Buffer.from(JSON.stringify(envelope), "utf8"),
        attributes: attributesOf(envelope),
        messageId,
        publishTime: new Date(NOW),
      })
    );
  const json = <T>(key: string): T => {
    const data = bucket.content(key);
    if (!data) throw new Error(`No object ${key}`);
    return JSON.parse(data.toString("utf8")) as T;
  };
  return { bucket, stores, logs, deliver, json };
};

describe("notification template catalog", () => {
  it("keeps the function copy equal to the N1 fixture catalog", () => {
    expect(NOTIFICATION_TEMPLATES).toEqual(notificationTemplates.templates);
  });

  it("names only schema fields in each placeholder, and the schema covers the catalog fields", () => {
    for (const template of NOTIFICATION_TEMPLATES) {
      const schema = Object.keys(CONTENT_SCHEMAS[template.type]);
      expect(schema).toEqual([...template.content_fields]);
      const named = new Set([
        ...placeholdersOf(template.subject),
        ...placeholdersOf(template.text),
      ]);
      expect([...named].every((field) => schema.includes(field))).toBe(true);
      expect(template.subject).not.toContain("\n");
    }
  });

  it("finds a template by type and version only", () => {
    expect(findTemplate(TemplateType.APPROVAL_REQUEST, 1)?.kind).toBe("approval.requested");
    expect(findTemplate(TemplateType.ORDER_CONFIRMATION, 1)?.kind).toBe("order.placed");
    expect(findTemplate(TemplateType.ORDER_CONFIRMATION, 2)).toBeUndefined();
    expect(findTemplate("invoice", 1)).toBeUndefined();
  });
});

describe("notification content schema", () => {
  it("accepts the content of each valid notification fixture", () => {
    const notifications = messages.valid.filter((entry) => entry.topic === "notifications");
    expect(notifications.length).toBeGreaterThanOrEqual(3);
    for (const { envelope } of notifications) {
      const { template, content } = envelope as ApprovalRequestedEnvelope | OrderPlacedEnvelope;
      expect(checkContent(template.type, content)).toEqual(
        expect.objectContaining({ ok: true })
      );
    }
  });

  it("accepts boundary values: zero items, a fractional total and a long company name", () => {
    expect(
      checkContent(TemplateType.APPROVAL_REQUEST, {
        company_name: "N".repeat(200),
        item_count: 0,
        total: "59.5",
        currency_code: "usd",
      })
    ).toEqual({
      ok: true,
      fields: {
        company_name: "N".repeat(200),
        item_count: "0",
        total: "59.5",
        currency_code: "USD",
      },
    });
  });

  it.each([
    [TemplateType.APPROVAL_REQUEST, approval.content],
    [TemplateType.ORDER_CONFIRMATION, order.content],
  ] as const)("keeps a total with the 20 decimal places of a Medusa raw amount in %s", (type, content) => {
    const total = "84.74576271186440677966";
    expect(checkContent(type, { ...content, total })).toEqual({
      ok: true,
      fields: expect.objectContaining({ total }),
    });
  });

  it.each([
    ["line breaks", "Acme\r\nBcc: x@example.test", "Acme Bcc: x@example.test"],
    ["line separators and tabs", "Acme\u2028\tTrading\u0000 Co", "Acme Trading Co"],
    ["surrounding and repeated spaces", "  Acme    Co  ", "Acme Co"],
    ["201 characters", "N".repeat(201), `${"N".repeat(199)}…`],
    ["wide characters", "\u{1F600}".repeat(201), `${"\u{1F600}".repeat(199)}…`],
  ])("puts a company name with %s on one line of at most 200 characters", (_, name, formatted) => {
    const check = checkContent(TemplateType.APPROVAL_REQUEST, { ...approval.content, company_name: name });
    expect(check).toEqual({ ok: true, fields: expect.objectContaining({ company_name: formatted }) });
    expect(oneLine(name)).toBe(formatted);
    expect([...formatted].length).toBeLessThanOrEqual(200);
  });

  it.each([
    ["a missing company name", { company_name: undefined }, ["company_name"]],
    ["an empty company name", { company_name: "  " }, ["company_name"]],
    ["a company name of control characters only", { company_name: "\r\n\u0000\u2028" }, ["company_name"]],
    ["a company name that is not text", { company_name: 7 }, ["company_name"]],
    ["a negative item count", { item_count: -1 }, ["item_count"]],
    ["a fractional item count", { item_count: 1.5 }, ["item_count"]],
    ["an item count as text", { item_count: "2" }, ["item_count"]],
    ["a total as a number", { total: 118 }, ["total"]],
    ["a negative total", { total: "-1" }, ["total"]],
    ["a total in exponent form", { total: "1e5" }, ["total"]],
    ["a total with spaces", { total: " 118" }, ["total"]],
    ["a total with a leading zero", { total: "0118" }, ["total"]],
    ["a total with an empty fraction", { total: "118." }, ["total"]],
    ["a currency code of four letters", { currency_code: "euro" }, ["currency_code"]],
    ["a missing currency code", { currency_code: undefined }, ["currency_code"]],
    [
      "several invalid fields",
      { company_name: null, total: null, currency_code: "1" },
      ["company_name", "total", "currency_code"],
    ],
  ])("rejects an approval request with %s, naming the fields only", (_, change, invalid) => {
    const content: Record<string, unknown> = { ...approval.content, ...change };
    for (const [name, value] of Object.entries(change)) {
      if (value === undefined) delete content[name];
    }
    expect(checkContent(TemplateType.APPROVAL_REQUEST, content)).toEqual({
      ok: false,
      invalid,
    });
  });

  it.each([
    ["a display ID of zero", { order_display_id: 0 }],
    ["a display ID as text", { order_display_id: "1001" }],
    ["an unsafe display ID", { order_display_id: 2 ** 53 }],
  ])("rejects an order confirmation with %s", (_, change) => {
    expect(
      checkContent(TemplateType.ORDER_CONFIRMATION, { ...order.content, ...change })
    ).toEqual({ ok: false, invalid: ["order_display_id"] });
  });

  it("ignores content fields that the template does not name", () => {
    expect(
      checkContent(TemplateType.ORDER_CONFIRMATION, { ...order.content, note: "\n" })
    ).toEqual(expect.objectContaining({ ok: true }));
  });

  it("does not read inherited properties as content fields", () => {
    const content = Object.create({ company_name: "Inherited" }) as Record<string, unknown>;
    Object.assign(content, { item_count: 1, total: "1", currency_code: "eur" });
    expect(checkContent(TemplateType.APPROVAL_REQUEST, content)).toEqual({
      ok: false,
      invalid: ["company_name"],
    });
  });
});

describe("notification rendering", () => {
  const render = (envelope: ApprovalRequestedEnvelope | OrderPlacedEnvelope) => {
    const template = findTemplate(envelope.template.type, envelope.template.version)!;
    const content = checkContent(template.type, envelope.content);
    if (!content.ok) throw new Error("invalid fixture content");
    return renderTemplate(template, content.fields);
  };

  it("renders the subject and the text of the approval request fixture", () => {
    expect(render(approval)).toEqual({ subject: APPROVAL_SUBJECT, text: APPROVAL_TEXT });
  });

  it("renders the subject and the text of the order confirmation fixture", () => {
    expect(render(order)).toEqual({ subject: ORDER_SUBJECT, text: ORDER_TEXT });
  });

  it("inserts a value as it is and never reads it as a placeholder", () => {
    const rendered = render(
      withContent(approval, { ...approval.content, company_name: "{{total}} & <b>Co</b>" })
    );
    expect(rendered.subject).toBe("Approval requested for a {{total}} & <b>Co</b> cart");
  });

  it("throws for a placeholder without a value", () => {
    expect(() =>
      renderTemplate({ ...NOTIFICATION_TEMPLATES[0]!, subject: "{{unknown}}" }, {})
    ).toThrow(/unknown field unknown/);
  });
});

describe("notification destinations", () => {
  it("maps every recipient to the test destination in provider-test mode, the default", () => {
    const policy = parseDestinationPolicy({});
    expect(policy).toEqual({ mode: "test", testDestination: DEFAULT_TEST_DESTINATION });
    expect(destinationOf(policy, approval.recipient)).toBe("delivered@notifications.test");
    expect(destinationOf(policy, order.recipient)).toBe("delivered@notifications.test");
  });

  it("uses a configured test destination", () => {
    const policy = parseDestinationPolicy({
      NOTIFICATION_DESTINATION_MODE: "test",
      NOTIFICATION_TEST_DESTINATION: " delivered+n2@capture.test ",
    });
    expect(destinationOf(policy, approval.recipient)).toBe("delivered+n2@capture.test");
  });

  it("addresses the resolved recipient in recipient mode", () => {
    const policy = parseDestinationPolicy({ NOTIFICATION_DESTINATION_MODE: "recipient" });
    expect(destinationOf(policy, approval.recipient)).toBe("approver-1@example.test");
    expect(destinationOf(policy, order.recipient)).toBe("buyer@example.test");
  });

  it.each([
    [{ NOTIFICATION_DESTINATION_MODE: "provider" }, /must be test or recipient/],
    [{ NOTIFICATION_TEST_DESTINATION: "not an address" }, /must be an e-mail address/],
    [{ NOTIFICATION_TEST_DESTINATION: "a@b" }, /must be an e-mail address/],
  ])("refuses the setting %j", (env, message) => {
    expect(() => parseDestinationPolicy(env)).toThrow(NotificationConfigError);
    expect(() => parseDestinationPolicy(env)).toThrow(message);
  });

  it.each([
    [undefined, "notifications"],
    ["", "notifications"],
    ["/captured/email/", "captured/email"],
    ["n2-run_1", "n2-run_1"],
  ])("reads the capture prefix %j as %j", (value, prefix) => {
    expect(parseCapturePrefix(value)).toBe(prefix);
  });

  it.each(["Upper", "a//b", "a/../b", "a b", `${"a".repeat(201)}`])(
    "refuses the capture prefix %j",
    (value) => {
      expect(() => parseCapturePrefix(value)).toThrow(NotificationConfigError);
    }
  );

  it("needs the bucket and refuses the client emulator variable", () => {
    expect(() => notificationStoresFromEnvironment({})).toThrow(CloudStorageConfigError);
    expect(() =>
      notificationStoresFromEnvironment({
        CLOUD_STORAGE_NOTIFICATIONS_BUCKET: "b2b-notifications",
        STORAGE_EMULATOR_HOST: "127.0.0.1:4443",
      })
    ).toThrow(/Unset STORAGE_EMULATOR_HOST/);
    const stores = notificationStoresFromEnvironment({
      CLOUD_STORAGE_NOTIFICATIONS_BUCKET: "b2b-notifications",
      CLOUD_STORAGE_EMULATOR_HOST: "127.0.0.1:4443",
      NOTIFICATION_CAPTURE_PREFIX: "captured",
      NOTIFICATION_DESTINATION_MODE: "recipient",
    });
    expect(stores.transport.bucket.name).toBe("b2b-notifications");
    expect(stores.transport.messageKey("e1")).toBe("captured/messages/e1.json");
    expect(stores.receipts.receiptKey("e1")).toBe("captured/receipts/e1.json");
    expect(stores.destination).toEqual({ mode: DestinationMode.RECIPIENT });
  });
});

const sendKeyOf = (envelope: Envelope) => {
  const notification = envelope as ApprovalRequestedEnvelope | OrderPlacedEnvelope;
  return deriveSendKey(notification.business_event_id, notification.recipient.id);
};

describe("notification function with the capture transport", () => {
  const messageKey = (envelope: Envelope) => `notifications/messages/${sendKeyOf(envelope)}.json`;
  const receiptKey = (envelope: Envelope) => `notifications/receipts/${sendKeyOf(envelope)}.json`;

  it("captures the approval request for each admin with the test destination and the logical recipient", async () => {
    const { bucket, deliver, json, logs } = setup();
    expect(await deliver(approval)).toEqual(
      expect.objectContaining({ outcome: "processed", eventId: approval.event_id })
    );
    expect(await deliver(secondAdmin)).toEqual(
      expect.objectContaining({ outcome: "processed", eventId: secondAdmin.event_id })
    );

    for (const envelope of [approval, secondAdmin]) {
      const captured = json<CapturedMessage>(messageKey(envelope));
      expect(captured).toEqual({
        version: 1,
        transport: "capture",
        delivery_key: sendKeyOf(envelope),
        event_id: envelope.event_id,
        business_event_id: "approval-appr_e4fixture01-requested",
        kind: "approval.requested",
        template: { type: "approval_request", version: 1 },
        destination_mode: "test",
        to: "delivered@notifications.test",
        intended_recipient: envelope.recipient,
        subject: APPROVAL_SUBJECT,
        text: APPROVAL_TEXT,
      });
    }
    expect(json<CapturedMessage>(messageKey(approval)).intended_recipient).toEqual({
      id: "cus_n1fixture01",
      role: "company_admin",
      email: "approver-1@example.test",
    });
    expect(json<CapturedMessage>(messageKey(secondAdmin)).intended_recipient.email).toBe(
      "approver-2@example.test"
    );
    expect(bucket.keys()).toEqual(
      [messageKey(approval), messageKey(secondAdmin), receiptKey(approval), receiptKey(secondAdmin)].sort()
    );
    expect(JSON.stringify(logs)).not.toMatch(/approver-\d@example\.test|Fixture Company/);
  });

  it("captures the order confirmation and stores a redacted receipt", async () => {
    const { bucket, deliver, json } = setup();
    await deliver(order);
    const captured = json<CapturedMessage>(messageKey(order));
    expect(captured).toEqual(
      expect.objectContaining({
        to: "delivered@notifications.test",
        intended_recipient: { id: "cus_n1fixture03", role: "buyer", email: "buyer@example.test" },
        subject: ORDER_SUBJECT,
        text: ORDER_TEXT,
      })
    );
    const message = bucket.objects.get(messageKey(order))!;
    expect(message.contentType).toBe("application/json");
    expect(message.metadata).toEqual({
      event_id: order.event_id,
      message_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });

    const receipt = json<DeliveryReceipt>(receiptKey(order));
    expect(receipt).toEqual({
      version: 2,
      state: "accepted",
      delivery_key: sendKeyOf(order),
      event_id: order.event_id,
      business_event_id: "order-order_e4fixture01-placed",
      kind: "order.placed",
      template: { type: "order_confirmation", version: 1 },
      recipient: { id: "cus_n1fixture03", role: "buyer" },
      destination_mode: "test",
      transport: "capture",
      content_sha256: contentDigest(captured),
      window_started_at: "2026-11-30T10:00:00.000Z",
      attempts: 1,
      transport_message_id: `${messageKey(order)}#${message.generation}`,
      accepted_at: "2026-11-30T10:00:00.000Z",
      timeline: [
        { at: "2026-11-30T10:00:00.000Z", event: "attempt", attempt: 1 },
        { at: "2026-11-30T10:00:00.000Z", event: "accepted" },
      ],
    });
    const text = bucket.content(receiptKey(order))!.toString("utf8");
    for (const secret of ["buyer@example.test", "delivered@notifications.test", "#1001", "Total"]) {
      expect(text).not.toContain(secret);
    }
  });

  it("addresses the resolved recipient in recipient mode and keeps the same logical recipient", async () => {
    const { deliver, json } = setup({ destination: { mode: "recipient" } });
    await deliver(order);
    expect(json<CapturedMessage>(messageKey(order))).toEqual(
      expect.objectContaining({
        destination_mode: "recipient",
        to: "buyer@example.test",
        intended_recipient: order.recipient,
      })
    );
  });

  it("keeps the subject on one line when the company name holds line breaks", async () => {
    const { deliver, json } = setup();
    const multiline = withContent(approval, {
      ...approval.content,
      company_name: "Acme\r\nBcc: someone@example.test",
    });
    expect((await deliver(multiline)).outcome).toBe("processed");
    const captured = json<CapturedMessage>(messageKey(approval));
    expect(captured.subject).toBe("Approval requested for a Acme Bcc: someone@example.test cart");
    expect(captured.to).toBe("delivered@notifications.test");
  });

  it("writes under a configured prefix", async () => {
    const { bucket, deliver } = setup({ prefix: "n2/captured" });
    await deliver(order);
    expect(bucket.keys()).toEqual([
      `n2/captured/messages/${sendKeyOf(order)}.json`,
      `n2/captured/receipts/${sendKeyOf(order)}.json`,
    ]);
  });

  it("writes nothing new for a duplicate delivery and a republish", async () => {
    const { bucket, deliver } = setup();
    await deliver(order, "m1");
    const before = new Map(
      bucket.keys().map((key) => [key, bucket.objects.get(key)!.generation])
    );
    expect((await deliver(order, "m1")).outcome).toBe("processed");
    expect((await deliver(order, "m2")).outcome).toBe("processed");
    expect(
      new Map(bucket.keys().map((key) => [key, bucket.objects.get(key)!.generation]))
    ).toEqual(before);
    // The message, the intent and the accepted receipt.
    expect(bucket.generations.size).toBe(3);
  });

  it("rejects invalid content with INVALID_CONTENT and records it without content or address", async () => {
    const { bucket, deliver, json, logs } = setup();
    const invalid = withContent(approval, {
      ...approval.content,
      company_name: { name: "Evil approver-1@example.test" },
      total: 118,
    });
    expect(await deliver(invalid, "bad1")).toEqual(
      expect.objectContaining({
        outcome: "rejected",
        code: "INVALID_CONTENT",
        reason: "INVALID_CONTENT: missing or invalid content fields: company_name, total",
      })
    );
    expect(bucket.keys()).toEqual(["notifications/rejections/notification/bad1.json"]);
    const record = json<Record<string, string>>("notifications/rejections/notification/bad1.json");
    expect(record).toEqual({
      function: "notification",
      event_id: approval.event_id,
      message_id: "bad1",
      code: "INVALID_CONTENT",
      reason: "INVALID_CONTENT: missing or invalid content fields: company_name, total",
      rejected_at: "2026-11-30T10:00:00.000Z",
    });
    expect(JSON.stringify(logs)).not.toMatch(/Evil|example\.test/);
  });

  it("rejects a contract violation before rendering, with the code of the trigger", async () => {
    const { bucket, deliver } = setup();
    const wrongRole = { ...order, recipient: { ...order.recipient, role: "company_admin" } };
    expect(await deliver(wrongRole as Envelope, "bad2")).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "INVALID_ENVELOPE" })
    );
    const quote = validFixture("quote-document-requested").envelope;
    expect(await deliver(quote, "bad3")).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "WRONG_TOPIC" })
    );
    expect(bucket.keys()).toEqual([
      "notifications/rejections/notification/bad2.json",
      "notifications/rejections/notification/bad3.json",
    ]);
  });

  it("rejects a delivery whose captured message has other content with CAPTURE_CONFLICT", async () => {
    const { bucket, deliver } = setup();
    bucket.put(messageKey(order), Buffer.from("{}"), { contentType: "application/json" });
    expect(await deliver(order)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "CAPTURE_CONFLICT" })
    );
    expect(bucket.content(messageKey(order))!.toString()).toBe("{}");
    // The intent stays: the send was not accepted and not refused.
    expect(JSON.parse(bucket.content(receiptKey(order))!.toString()).state).toBe("sending");
  });

  it("rejects a delivery whose message changed with the destination mode, and keeps the first capture", async () => {
    const bucket = new InMemoryObjectStore("b2b-notifications");
    await setup({}, bucket).deliver(order);
    const first = bucket.content(messageKey(order))!;
    const receipt = bucket.content(receiptKey(order))!;
    const changed = setup({ destination: { mode: "recipient" } }, bucket);
    // The receipt keeps the digest of the first message, so it detects the change.
    expect(await changed.deliver(order)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "RECEIPT_CONFLICT" })
    );
    expect(bucket.content(messageKey(order))).toEqual(first);
    expect(bucket.content(receiptKey(order))).toEqual(receipt);
  });

  it("rejects a delivery whose receipt names other content with RECEIPT_CONFLICT", async () => {
    const { bucket, deliver } = setup();
    bucket.put(
      receiptKey(order),
      Buffer.from(JSON.stringify({ version: 1, delivery_key: order.event_id, content_sha256: "0" })),
      { contentType: "application/json" }
    );
    expect(await deliver(order)).toEqual(
      expect.objectContaining({ outcome: "rejected", code: "RECEIPT_CONFLICT" })
    );
  });

  it("retries a storage failure and then captures the message once", async () => {
    const { bucket, deliver, logs } = setup();
    bucket.fail("createObject", Object.assign(new Error("connect ECONNREFUSED"), { code: 503 }));
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    expect(bucket.keys()).toEqual([]);
    expect(logs.at(-1)).toEqual(expect.objectContaining({ outcome: "retry", terminal: false }));
    expect((await deliver(order)).outcome).toBe("processed");
    expect(bucket.keys()).toEqual([messageKey(order), receiptKey(order)]);
  });

  it("completes the receipt on the next attempt when the process failed after the capture", async () => {
    const { bucket, deliver, json } = setup();
    bucket.lostResponses.add(messageKey(order));
    // The capture succeeds, but its response is lost: the send is ambiguous.
    await expect(deliver(order)).rejects.toBeInstanceOf(RetryableDeliveryError);
    const message = bucket.objects.get(messageKey(order))!.generation;
    expect(json<DeliveryReceipt>(receiptKey(order)).state).toBe("sending");
    expect((await deliver(order)).outcome).toBe("processed");
    expect(bucket.objects.get(messageKey(order))!.generation).toBe(message);
    expect(json<DeliveryReceipt>(receiptKey(order))).toEqual(
      expect.objectContaining({
        state: "accepted",
        attempts: 2,
        transport_message_id: `${messageKey(order)}#${message}`,
      })
    );
    // One message and three receipt generations: two intents and the accepted state.
    expect(bucket.generations.size).toBe(4);
  });

  it("retries when the captured message disappears between the create and the read", async () => {
    const bucket = new InMemoryObjectStore("b2b-notifications");
    const transport = new CaptureTransport(bucket);
    bucket.put(transport.messageKey(sendKeyOf(order)), Buffer.from("{}"), {
      contentType: "application/json",
    });
    const { deliver } = setup({}, bucket);
    const original = bucket.getObject.bind(bucket);
    bucket.getObject = async (key) => {
      bucket.delete(key);
      return original(key);
    };
    await expect(deliver(order)).rejects.toThrow(/OBJECT_REMOVED/);
  });
});
