import {
  approvalRequestedEventId,
  approvalRequestedIntent,
  orderPlacedEventId,
  orderPlacedIntent,
  PUBLICATION_KIND_TOPICS,
  PublicationKind,
  PublicationTopic,
  quoteDocumentRequestedEventId,
  quoteDocumentRequestedIntent,
} from "../../../modules/publication/envelopes";

describe("publication event IDs", () => {
  it("names one logical effect per business key", () => {
    expect(approvalRequestedEventId("appr_01ABC")).toBe(
      "approval-appr_01ABC-requested"
    );
    expect(orderPlacedEventId("order_01ABC")).toBe("order-order_01ABC-placed");
    expect(quoteDocumentRequestedEventId("quo_01ABC", 2)).toBe(
      "quote-quo_01ABC-sent-r2"
    );
  });

  it.each(["", "appr-1", "appr 1", "appr_1\n", undefined])(
    "rejects the ID %j, which would make the event ID ambiguous",
    (id) => {
      expect(() => approvalRequestedEventId(id as string)).toThrow(
        "approval_id must be a non-empty ID of letters, digits and underscores"
      );
    }
  );

  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])(
    "rejects the quote revision %p",
    (revision) => {
      expect(() => quoteDocumentRequestedEventId("quo_1", revision)).toThrow(
        "revision must be a positive integer"
      );
    }
  );
});

describe("publication intents", () => {
  it("builds the version 1 approval envelope from committed fields only", () => {
    const intent = approvalRequestedIntent({
      id: "appr_1",
      cart_id: "cart_1",
      created_at: "2026-11-29T10:00:00.123Z",
    });
    expect(intent).toEqual({
      event_id: "approval-appr_1-requested",
      topic: PublicationTopic.NOTIFICATIONS,
      kind: PublicationKind.APPROVAL_REQUESTED,
      envelope: {
        version: 1,
        event_id: "approval-appr_1-requested",
        kind: "approval.requested",
        approval_id: "appr_1",
        cart_id: "cart_1",
        occurred_at: "2026-11-29T10:00:00.123Z",
      },
    });
  });

  it("builds the same order intent from a Date and from its ISO string", () => {
    const created = new Date("2026-11-29T10:00:00.123Z");
    const fromDate = orderPlacedIntent({
      id: "order_1",
      cart_id: "cart_1",
      created_at: created,
    });
    const fromString = orderPlacedIntent({
      id: "order_1",
      cart_id: "cart_1",
      created_at: created.toISOString(),
    });
    expect(JSON.stringify(fromDate)).toBe(JSON.stringify(fromString));
    expect(fromDate.envelope).toEqual({
      version: 1,
      event_id: "order-order_1-placed",
      kind: "order.placed",
      order_id: "order_1",
      cart_id: "cart_1",
      occurred_at: "2026-11-29T10:00:00.123Z",
    });
  });

  it("routes a sent quote revision to the quote-documents topic", () => {
    const intent = quoteDocumentRequestedIntent({
      quote_id: "quo_1",
      revision: 3,
      snapshot: { total: "48.00" },
      sent_at: "2026-11-29T10:00:00.000Z",
    });
    expect(intent.topic).toBe(PublicationTopic.QUOTE_DOCUMENTS);
    expect(intent.envelope).toEqual({
      version: 1,
      event_id: "quote-quo_1-sent-r3",
      kind: "quote.document.requested",
      quote_id: "quo_1",
      revision: 3,
      snapshot: { total: "48.00" },
      occurred_at: "2026-11-29T10:00:00.000Z",
    });
  });

  it("maps every kind to one topic", () => {
    expect(PUBLICATION_KIND_TOPICS).toEqual({
      "approval.requested": "notifications",
      "order.placed": "notifications",
      "quote.document.requested": "quote-documents",
    });
  });

  it.each([
    () =>
      approvalRequestedIntent({
        id: "appr_1",
        cart_id: "cart-1",
        created_at: new Date(),
      }),
    () =>
      orderPlacedIntent({
        id: "order_1",
        cart_id: "cart_1",
        created_at: "not a time",
      }),
  ])("rejects an invalid committed field (%#)", (build) => {
    expect(build).toThrow();
  });
});
