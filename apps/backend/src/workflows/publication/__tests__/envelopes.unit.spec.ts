import {
  approvalRequestedEventId,
  approvalRequestedIntent,
  assertPublicationEnvelopeFits,
  measurePublicationEnvelope,
  orderPlacedEventId,
  orderPlacedIntent,
  PUBLICATION_ENVELOPE_VERSION,
  PUBLICATION_KIND_TOPICS,
  PUBLICATION_MESSAGE_MAX_BYTES,
  publicationEnvelopeProblem,
  PublicationKind,
  PublicationTopic,
  quoteDocumentRequestedEventId,
  quoteDocumentRequestedIntent,
  type QuoteDocumentRequestedEnvelope,
} from "../../../modules/publication/envelopes";
import { publicationMessage } from "../../../modules/publication/transport";
import { quoteFixtureSnapshot, readEventFixture } from "./event-fixtures";

type Contract = {
  version: number;
  max_message_bytes: number;
  kinds: Record<string, string>;
  attributes: string[];
  oversize: {
    fixture: string;
    padding_character: string;
    largest_accepted_bytes: number;
    first_rejected_bytes: number;
  };
};

type ValidFixture = {
  name: string;
  topic: string;
  attributes: Record<string, string>;
  envelope: Record<string, unknown> & { occurred_at: string };
};

const contract = readEventFixture<Contract>("contract.json");
const fixtures = readEventFixture<{ valid: ValidFixture[] }>("messages.json");
const fixture = (name: string) =>
  fixtures.valid.find((entry) => entry.name === name)!;

/**
 * The quote fixture with its first line title padded until the message data
 * has `bytes` bytes, as `contract.json` describes. The padding uses a
 * three-byte character, so a check of string length instead of UTF-8 bytes
 * accepts the first rejected size.
 */
const paddedQuoteInput = (bytes: number) => {
  const base = fixture(contract.oversize.fixture)
    .envelope as unknown as QuoteDocumentRequestedEnvelope;
  const lines = base.snapshot.lines;
  const input = (title: string) => ({
    quote_id: base.quote_id,
    revision: base.revision,
    snapshot: {
      ...base.snapshot,
      lines: [{ ...lines[0], title }, ...lines.slice(1)],
    },
    sent_at: base.occurred_at,
  });
  const empty = Buffer.byteLength(
    JSON.stringify(quoteDocumentRequestedIntent(input("")).envelope),
    "utf8"
  );
  const missing = bytes - empty;
  const wide = contract.oversize.padding_character;
  const wideBytes = Buffer.byteLength(wide, "utf8");
  const title =
    "a".repeat(missing % wideBytes) +
    wide.repeat(Math.floor(missing / wideBytes));
  return input(title);
};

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
    const snapshot = quoteFixtureSnapshot();
    const intent = quoteDocumentRequestedIntent({
      quote_id: "quo_1",
      revision: 3,
      snapshot,
      sent_at: "2026-11-29T10:00:00.000Z",
    });
    expect(intent.topic).toBe(PublicationTopic.QUOTE_DOCUMENTS);
    expect(intent.envelope).toEqual({
      version: 1,
      event_id: "quote-quo_1-sent-r3",
      kind: "quote.document.requested",
      quote_id: "quo_1",
      revision: 3,
      snapshot,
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

describe("transport contract fixtures (E4)", () => {
  it("uses the version, cap and kind topics of the shared contract", () => {
    expect(PUBLICATION_ENVELOPE_VERSION).toBe(contract.version);
    expect(PUBLICATION_MESSAGE_MAX_BYTES).toBe(contract.max_message_bytes);
    expect(PUBLICATION_MESSAGE_MAX_BYTES).toBe(128 * 1024);
    expect(PUBLICATION_KIND_TOPICS).toEqual(contract.kinds);
  });

  it.each([
    [
      "approval-requested",
      (envelope: Record<string, unknown>) =>
        approvalRequestedIntent({
          id: envelope.approval_id as string,
          cart_id: envelope.cart_id as string,
          created_at: envelope.occurred_at as string,
        }),
    ],
    [
      "order-placed",
      (envelope: Record<string, unknown>) =>
        orderPlacedIntent({
          id: envelope.order_id as string,
          cart_id: envelope.cart_id as string,
          created_at: envelope.occurred_at as string,
        }),
    ],
    [
      "quote-document-requested",
      (envelope: Record<string, unknown>) =>
        quoteDocumentRequestedIntent({
          quote_id: envelope.quote_id as string,
          revision: envelope.revision as number,
          snapshot: envelope.snapshot as QuoteDocumentRequestedEnvelope["snapshot"],
          sent_at: envelope.occurred_at as string,
        }),
    ],
  ])("publishes the %s fixture byte for byte", (name, build) => {
    const expected = fixture(name);
    const message = publicationMessage(build(expected.envelope));
    expect(message.topic).toBe(expected.topic);
    expect(message.attributes).toEqual(expected.attributes);
    expect(Object.keys(message.attributes).sort()).toEqual(
      [...contract.attributes].sort()
    );
    expect(message.data.toString("utf8")).toBe(
      JSON.stringify(expected.envelope)
    );
  });
});

describe("message size cap (E4)", () => {
  it("accepts the largest message and rejects the first larger one", () => {
    const largest = quoteDocumentRequestedIntent(
      paddedQuoteInput(contract.oversize.largest_accepted_bytes)
    );
    const data = publicationMessage(largest).data;
    expect(data.length).toBe(PUBLICATION_MESSAGE_MAX_BYTES);
    // The padding is multi-byte, so the string is shorter than the bytes.
    expect(data.toString("utf8").length).toBeLessThan(data.length);
    expect(measurePublicationEnvelope(largest.envelope)).toEqual({
      bytes: PUBLICATION_MESSAGE_MAX_BYTES,
      limit: PUBLICATION_MESSAGE_MAX_BYTES,
      fits: true,
    });

    const first = paddedQuoteInput(contract.oversize.first_rejected_bytes);
    expect(() => quoteDocumentRequestedIntent(first)).toThrow(
      "The quote.document.requested message is 131073 bytes. The limit is 131072 bytes."
    );
  });

  it("measures UTF-8 bytes, not characters", () => {
    const snapshot = quoteFixtureSnapshot();
    const envelope = quoteDocumentRequestedIntent({
      quote_id: "quo_1",
      revision: 1,
      snapshot: {
        ...snapshot,
        lines: [{ ...snapshot.lines[0], title: "€" }],
      },
      sent_at: "2026-11-30T09:00:00.000Z",
    }).envelope;
    const size = measurePublicationEnvelope(envelope);
    expect(size.bytes).toBe(JSON.stringify(envelope).length + 2);
    expect(assertPublicationEnvelopeFits(envelope)).toEqual(size);
  });
});

describe("publish-time envelope checks (E4)", () => {
  const order = orderPlacedIntent({
    id: "order_e4check",
    cart_id: "cart_e4check",
    created_at: "2026-11-30T09:00:00.000Z",
  });
  const row = (envelope: unknown, over: Partial<typeof order> = {}) => ({
    event_id: order.event_id,
    topic: order.topic,
    kind: order.kind,
    ...over,
    envelope,
  });
  const bytes = (envelope: unknown) =>
    Buffer.from(JSON.stringify(envelope ?? null), "utf8");

  it("accepts a version 1 row that fits", () => {
    expect(
      publicationEnvelopeProblem(row(order.envelope), bytes(order.envelope))
    ).toBeUndefined();
  });

  it.each([
    ["null", null, "INVALID_ENVELOPE: the envelope is not a JSON object"],
    ["an array", [1], "INVALID_ENVELOPE: the envelope is not a JSON object"],
    [
      "version 2",
      { ...order.envelope, version: 2 },
      "UNSUPPORTED_VERSION: the envelope version is 2. This publisher sends version 1.",
    ],
    [
      "no version",
      { ...order.envelope, version: undefined },
      "UNSUPPORTED_VERSION: the envelope version is missing. This publisher sends version 1.",
    ],
    [
      "a text version",
      { ...order.envelope, version: "buyer@example.com" },
      "UNSUPPORTED_VERSION: the envelope version is of type string. This publisher sends version 1.",
    ],
    [
      "an unknown kind",
      { ...order.envelope, kind: "order.refunded" },
      "UNKNOWN_KIND: the envelope kind has no topic",
    ],
    [
      "another event ID",
      { ...order.envelope, event_id: "order-order_other-placed" },
      "INVALID_ENVELOPE: the envelope event ID, kind or topic differs from its row",
    ],
  ])("fails a row with %s", (_name, envelope, reason) => {
    expect(publicationEnvelopeProblem(row(envelope), bytes(envelope))).toEqual({
      code: reason.split(":")[0],
      reason,
    });
  });

  it("fails a row whose topic does not carry its kind", () => {
    expect(
      publicationEnvelopeProblem(
        row(order.envelope, { topic: "quote-documents" }),
        bytes(order.envelope)
      )?.code
    ).toBe("INVALID_ENVELOPE");
  });

  it("fails message data over the cap and names only the sizes", () => {
    const padded = { ...order.envelope, padding: "€".repeat(43_691) };
    const data = bytes(padded);
    expect(data.length).toBeGreaterThan(PUBLICATION_MESSAGE_MAX_BYTES);
    expect(publicationEnvelopeProblem(row(padded), data)).toEqual({
      code: "MESSAGE_TOO_LARGE",
      reason: `MESSAGE_TOO_LARGE: the message data is ${data.length} bytes. The limit is 131072 bytes.`,
    });
  });
});
