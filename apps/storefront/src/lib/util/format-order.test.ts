import { describe, expect, it } from "vitest"
import { formatAddressLine, formatOrderDate } from "./format-order"

describe("formatOrderDate", () => {
  it("counts months from one", () => {
    expect(formatOrderDate(new Date(2026, 11, 8))).toBe("8-12-2026")
    expect(formatOrderDate(new Date(2026, 0, 31))).toBe("31-1-2026")
  })
})

describe("formatAddressLine", () => {
  it("leaves out empty parts", () => {
    expect(
      formatAddressLine({
        postal_code: "1401",
        city: "Copenhagen",
        province: "",
        country_code: "dk",
      })
    ).toBe("1401, Copenhagen, DK")
    expect(formatAddressLine({ city: "Berlin", province: null })).toBe("Berlin")
    expect(formatAddressLine(undefined)).toBe("")
  })

  it("keeps every part that has a value", () => {
    expect(
      formatAddressLine({
        postal_code: "10115",
        city: "Berlin",
        province: "Berlin",
        country_code: "de",
      })
    ).toBe("10115, Berlin, Berlin, DE")
  })
})
