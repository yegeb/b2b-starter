export const EMPTY_DISPLAY_VALUE = "-";

type DisplayPart = string | null | undefined;

const presentPart = (part: DisplayPart) => {
  const value = part?.trim();
  return value ? value : undefined;
};

const joinPresentParts = (parts: DisplayPart[], separator: string) =>
  parts
    .map(presentPart)
    .filter((part): part is string => part !== undefined)
    .join(separator);

/**
 * Returns the value, or the empty display value when it has no text.
 */
export const formatDisplayValue = (value: DisplayPart) =>
  presentPart(value) ?? EMPTY_DISPLAY_VALUE;

/**
 * Formats a postal address as "address, city, state zip".
 * Leaves out each part that has no value.
 */
export const formatAddress = ({
  address,
  city,
  state,
  zip,
}: {
  address?: DisplayPart;
  city?: DisplayPart;
  state?: DisplayPart;
  zip?: DisplayPart;
}) =>
  joinPresentParts(
    [address, city, joinPresentParts([state, zip], " ")],
    ", "
  ) || EMPTY_DISPLAY_VALUE;

/**
 * Formats a person name as "first last".
 * Leaves out each part that has no value.
 */
export const formatFullName = ({
  first_name,
  last_name,
}: {
  first_name?: DisplayPart;
  last_name?: DisplayPart;
}) => joinPresentParts([first_name, last_name], " ") || EMPTY_DISPLAY_VALUE;
