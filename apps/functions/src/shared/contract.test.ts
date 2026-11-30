import { describe, expect, it } from "vitest";
import {
  contract,
  dataOf,
  messages,
  paddedQuoteEnvelope,
  validFixture,
} from "../../test/fixtures.ts";
import {
  ENVELOPE_VERSION,
  KIND_TOPICS,
  MESSAGE_MAX_BYTES,
  parseEnvelope,
  safeEventId,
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
