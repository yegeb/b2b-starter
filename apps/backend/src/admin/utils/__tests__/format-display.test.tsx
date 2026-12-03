import { describe, expect, it } from "vitest";
import {
  EMPTY_DISPLAY_VALUE,
  formatAddress,
  formatDisplayValue,
  formatFullName,
} from "../format-display";

describe("formatAddress", () => {
  it("joins all parts", () => {
    expect(
      formatAddress({
        address: "Vesterbrogade 1",
        city: "Copenhagen",
        state: "Capital Region",
        zip: "1620",
      })
    ).toBe("Vesterbrogade 1, Copenhagen, Capital Region 1620");
  });

  it("shows only the city when it is the only part", () => {
    expect(
      formatAddress({ address: null, city: "Copenhagen", state: null, zip: null })
    ).toBe("Copenhagen");
  });

  it("leaves out missing parts between present parts", () => {
    expect(formatAddress({ address: "Main St 5", zip: "34000" })).toBe(
      "Main St 5, 34000"
    );
    expect(formatAddress({ city: "Istanbul", state: "Istanbul" })).toBe(
      "Istanbul, Istanbul"
    );
  });

  it("returns the empty display value when no part has a value", () => {
    expect(
      formatAddress({ address: null, city: null, state: null, zip: null })
    ).toBe(EMPTY_DISPLAY_VALUE);
    expect(formatAddress({})).toBe(EMPTY_DISPLAY_VALUE);
  });

  it("treats empty and blank strings as missing", () => {
    expect(
      formatAddress({ address: "", city: "Copenhagen", state: "  ", zip: "" })
    ).toBe("Copenhagen");
    expect(formatAddress({ address: "", city: " ", state: "", zip: "" })).toBe(
      EMPTY_DISPLAY_VALUE
    );
  });
});

describe("formatFullName", () => {
  it("joins the first and last name", () => {
    expect(formatFullName({ first_name: "Ada", last_name: "Lovelace" })).toBe(
      "Ada Lovelace"
    );
  });

  it("shows only the part that has a value", () => {
    expect(formatFullName({ first_name: "Ada", last_name: null })).toBe("Ada");
    expect(formatFullName({ first_name: "", last_name: "Lovelace" })).toBe(
      "Lovelace"
    );
  });

  it("returns the empty display value when no part has a value", () => {
    expect(formatFullName({ first_name: null, last_name: undefined })).toBe(
      EMPTY_DISPLAY_VALUE
    );
  });
});

describe("formatDisplayValue", () => {
  it("returns a value that has text", () => {
    expect(formatDisplayValue("Copenhagen")).toBe("Copenhagen");
  });

  it("returns the empty display value for null, undefined and blank text", () => {
    expect(formatDisplayValue(null)).toBe(EMPTY_DISPLAY_VALUE);
    expect(formatDisplayValue(undefined)).toBe(EMPTY_DISPLAY_VALUE);
    expect(formatDisplayValue(" ")).toBe(EMPTY_DISPLAY_VALUE);
  });
});
