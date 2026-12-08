/**
 * Day-month-year of a date, such as 8-12-2026. `Date.getMonth` counts from
 * zero, so the month is one more than it returns.
 */
export const formatOrderDate = (date: Date): string =>
  `${date.getDate()}-${date.getMonth() + 1}-${date.getFullYear()}`

type AddressLine = {
  postal_code?: string | null
  city?: string | null
  province?: string | null
  country_code?: string | null
}

/** Postal code, city, province and country of an address, without empty parts. */
export const formatAddressLine = (address?: AddressLine | null): string =>
  [
    address?.postal_code,
    address?.city,
    address?.province,
    address?.country_code?.toUpperCase(),
  ]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(", ")
