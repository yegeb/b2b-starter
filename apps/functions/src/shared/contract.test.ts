import { describe, expect, it } from "vitest";
import {
  contract,
  dataOf,
  messages,
  notificationTemplates,
  paddedQuoteEnvelope,
  validFixture,
} from "../../test/fixtures.ts";
import {
  type ApprovalRequestedEnvelope,
  ENVELOPE_VERSION,
  KIND_TOPICS,
  MESSAGE_MAX_BYTES,
  NOTIFICATION_ROUTES,
  parseEnvelope,
  safeEventId,
  TEMPLATE_VERSION,
  Topic,
} from "./contract.ts";

describe("version 1 contract", () => {
  it("uses the version, cap and kind topics of the shared fixtures", () => {
    expect(ENVELOPE_VERSION).toBe(contract.version);
    expect(MESSAGE_MAX_BYTES).toBe(contract.max_message_bytes);
    expect(MESSAGE_MAX_BYTES).toBe(128 * 1024);
    expect(KIND_TOPICS).toEqual(contract.kinds);
  });

  it.each(messages.valid.map((fixture) => [fixture.name, fixture] as const))(
    "accepts the valid %s fixture on its topic",
    (_name, fixture) => {
      const result = parseEnvelope(
        fixture.topic,
        dataOf(fixture),
        fixture.attributes
      );
      expect(result).toEqual({ ok: true, envelope: fixture.envelope });
    }
  );

  it.each(messages.rejected.map((fixture) => [fixture.name, fixture] as const))(
    "rejects the %s fixture with its terminal code",
    (_name, fixture) => {
      const result = parseEnvelope(
        fixture.topic,
        dataOf(fixture),
        fixture.attributes
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.rejection.code).toBe(fixture.code);
      // The detail names sizes, versions and fields, never content.
      for (const secret of fixture.must_not_log ?? []) {
        expect(result.rejection.detail).not.toContain(secret);
      }
    }
  );

  it("accepts the largest message and rejects the first larger one", () => {
    const largest = paddedQuoteEnvelope(contract.oversize.largest_accepted_bytes);
    const data = Buffer.from(JSON.stringify(largest), "utf8");
    expect(data.length).toBe(MESSAGE_MAX_BYTES);
    // The padding is multi-byte, so a check of string length would pass the
    // first rejected size.
    expect(data.toString("utf8").length).toBeLessThan(MESSAGE_MAX_BYTES);
    expect(parseEnvelope(Topic.QUOTE_DOCUMENTS, data).ok).toBe(true);

    const first = Buffer.from(
      JSON.stringify(paddedQuoteEnvelope(contract.oversize.first_rejected_bytes)),
      "utf8"
    );
    expect(parseEnvelope(Topic.QUOTE_DOCUMENTS, first)).toEqual({
      ok: false,
      rejection: {
        code: "MESSAGE_TOO_LARGE",
        detail: "the message data is 131073 bytes. The limit is 131072 bytes.",
      },
    });
  });

  it("accepts a message without attributes and fields that the contract does not name", () => {
    const { envelope } = validFixture("order-placed");
    const data = Buffer.from(JSON.stringify({ ...envelope, trace: "t1" }), "utf8");
    expect(parseEnvelope(Topic.NOTIFICATIONS, data).ok).toBe(true);
  });

  it.each([
    [{ revision: 0 }, "revision"],
    [{ revision: 1.5 }, "revision"],
    [{ snapshot: [] }, "snapshot"],
    [{ occurred_at: "2026-11-30" }, "occurred_at"],
    [{ quote_id: "quo-1" }, "quote_id"],
  ])("rejects the quote field change %j", (change, field) => {
    const { envelope } = validFixture("quote-document-requested");
    const result = parseEnvelope(
      Topic.QUOTE_DOCUMENTS,
      Buffer.from(JSON.stringify({ ...envelope, ...change }), "utf8")
    );
    expect(result).toEqual({
      ok: false,
      rejection: {
        code: "INVALID_ENVELOPE",
        detail: expect.stringContaining(field),
      },
    });
  });

  it("logs only event IDs that have the business ID shape", () => {
    expect(safeEventId("order-order_01ABC-placed")).toBe(
      "order-order_01ABC-placed"
    );
    expect(safeEventId("buyer@example.com")).toBeUndefined();
    expect(safeEventId("a b")).toBeUndefined();
    expect(safeEventId(7)).toBeUndefined();
  });
});

describe("notification fan-out (N1)", () => {
  it("checks the recipient role and the template type of the shared contract", () => {
    expect(
      Object.fromEntries(
        Object.entries(NOTIFICATION_ROUTES).map(([kind, route]) => [
          kind,
          { recipient_role: route.role, template_type: route.template },
        ])
      )
    ).toEqual(contract.notifications.routes);
  });

  it("accepts one envelope for each admin of one approval request", () => {
    const first = validFixture("approval-requested")
      .envelope as ApprovalRequestedEnvelope;
    const second = validFixture("approval-requested-second-admin")
      .envelope as ApprovalRequestedEnvelope;
    expect(first.business_event_id).toBe(second.business_event_id);
    expect(first.event_id).not.toBe(second.event_id);
    for (const envelope of [first, second]) {
      expect(envelope.event_id).toBe(
        `${envelope.business_event_id}-to-${envelope.recipient.id}`
      );
      expect(
        parseEnvelope(
          Topic.NOTIFICATIONS,
          Buffer.from(JSON.stringify(envelope), "utf8")
        ).ok
      ).toBe(true);
    }
  });

  it.each([
    [{ business_event_id: "approval-appr_other-requested" }, "business_event_id"],
    [{ company_id: undefined }, "company_id"],
    [{ recipient: undefined }, "recipient.id"],
    [{ template: { type: "order_confirmation", version: 1 } }, "template"],
    [{ template: { type: "approval_request", version: 0 } }, "template"],
    [{ template: { type: "approval_request", version: 2 } }, "template"],
    [{ content: "text" }, "content"],
  ])("rejects the approval field change %j", (change, field) => {
    const { envelope } = validFixture("approval-requested");
    const result = parseEnvelope(
      Topic.NOTIFICATIONS,
      Buffer.from(JSON.stringify({ ...envelope, ...change }), "utf8")
    );
    expect(result).toEqual({
      ok: false,
      rejection: {
        code: "INVALID_ENVELOPE",
        detail: expect.stringContaining(field),
      },
    });
  });

  it("names the template of its kind for each notification fixture, with every content field", () => {
    for (const fixture of messages.valid.filter(
      (entry) => entry.topic === Topic.NOTIFICATIONS
    )) {
      const envelope = fixture.envelope as {
        kind: string;
        template: { type: string; version: number };
        content: Record<string, unknown>;
        recipient: { role: string };
      };
      const template = notificationTemplates.templates.find(
        (entry) =>
          entry.type === envelope.template.type &&
          entry.version === envelope.template.version
      );
      expect(template).toEqual(
        expect.objectContaining({
          kind: envelope.kind,
          recipient_role: envelope.recipient.role,
        })
      );
      expect(Object.keys(envelope.content).sort()).toEqual(
        [...template!.content_fields].sort()
      );
    }
  });

  it("uses only content fields in each template and keeps one template per kind", () => {
    expect(
      notificationTemplates.templates.map((template) => template.kind).sort()
    ).toEqual(Object.keys(NOTIFICATION_ROUTES).sort());
    for (const template of notificationTemplates.templates) {
      expect(template.version).toBe(TEMPLATE_VERSION);
      const route =
        NOTIFICATION_ROUTES[template.kind as keyof typeof NOTIFICATION_ROUTES];
      expect(route).toEqual({
        role: template.recipient_role,
        template: template.type,
      });
      const placeholders = [
        ...`${template.subject}\n${template.text}`.matchAll(/{{(\w+)}}/g),
      ].map((match) => match[1]);
      expect(placeholders.length).toBeGreaterThan(0);
      for (const field of placeholders) {
        expect(template.content_fields).toContain(field);
      }
    }
  });
});
