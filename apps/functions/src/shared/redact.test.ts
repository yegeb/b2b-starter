import { describe, expect, it } from "vitest";
import { redactionCases } from "../../test/fixtures.ts";
import { MAX_REASON_LENGTH, reasonOf, redactText, safeCode } from "./redact.ts";

describe("redaction", () => {
  it.each(redactionCases)("redacts $input", ({ input, expected }) => {
    expect(redactText(input)).toBe(expected);
  });

  it("prefixes the code and bounds the length", () => {
    expect(reasonOf("EXPIRED", "old\nsecond line")).toBe("EXPIRED: old");
    expect(reasonOf("X", "y".repeat(1_000))).toHaveLength(MAX_REASON_LENGTH);
  });

  it("keeps only upper-case codes", () => {
    expect(safeCode("RECIPIENT_REJECTED", "F")).toBe("RECIPIENT_REJECTED");
    expect(safeCode("buyer@example.com", "F")).toBe("F");
    expect(safeCode(undefined, "F")).toBe("F");
  });
});
