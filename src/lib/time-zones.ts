/**
 * The district's timezone — what "6:04 PM" means on a recorded vote, and which
 * calendar day a meeting's own day runs from.
 *
 * Pure module (no db import) so it is safe to import from server query code AND
 * from the "use client" settings <select>, the same way public-visibility.ts is.
 *
 * Until this existed, `America/Chicago` was a constant in three places. Every
 * district on the product is in Chicagoland, so it was right — but it is the
 * kind of right that stops being right without any code changing, the first
 * time a district outside Central time signs up.
 */

/** A district that has never chosen is Central — where all of them are today. */
export const DEFAULT_TIME_ZONE = "America/Chicago";

/** Settings key. A feature's name is its settings key here too. */
export const TIME_ZONE_SETTING_KEY = "timeZone";

/**
 * What the Settings page offers. Not the whole IANA database: a school board
 * sits in one of these, and a list of six hundred zones is a worse control than
 * a list of seven. `isValidTimeZone` is deliberately wider, so a zone set by
 * hand or by a future signup flow is not rejected for missing this list.
 */
export const TIME_ZONE_OPTIONS = [
  { value: "America/New_York", label: "Eastern — New York" },
  { value: "America/Chicago", label: "Central — Chicago" },
  { value: "America/Denver", label: "Mountain — Denver" },
  { value: "America/Phoenix", label: "Mountain, no DST — Phoenix" },
  { value: "America/Los_Angeles", label: "Pacific — Los Angeles" },
  { value: "America/Anchorage", label: "Alaska — Anchorage" },
  { value: "Pacific/Honolulu", label: "Hawaii — Honolulu" },
] as const;

/**
 * Does the runtime know this zone? Asked of Intl rather than of the list above,
 * because the list is a convenience for the picker and this is a correctness
 * check: storing a zone Intl cannot format would make every recorded time on
 * that district throw at render.
 */
export function isValidTimeZone(timeZone: string): boolean {
  if (!timeZone) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone to actually use. Falls back to Central for a district that has not
 * set one, and for a stored value this runtime cannot format — a zone dropped
 * from the tz database must not take the whole page down with it.
 */
export function resolveTimeZone(stored: string | null | undefined): string {
  const trimmed = (stored ?? "").trim();
  return trimmed && isValidTimeZone(trimmed) ? trimmed : DEFAULT_TIME_ZONE;
}
