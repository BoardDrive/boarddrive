// Shared logic for gating PUBLISHED meetings from unauthenticated (public)
// visitors until N hours before their scheduled date/time. Pure module (no
// db import) so it's safe to import from server query code AND "use client"
// components (the settings page's delay <select>).

import { DEFAULT_TIME_ZONE } from "@/lib/time-zones";

/** Longest delay a district may choose, in days. */
export const MAX_PUBLIC_VIEW_DELAY_DAYS = 30;

const HOURS_PER_DAY = 24;

/** "1 day (24 hours)", "7 days (168 hours)". Districts think in days, so days
 *  lead; the hours are what is stored and what the visibility math uses. */
export function formatDelayDays(hours: number): string {
  const days = hours / HOURS_PER_DAY;
  return `${days} ${days === 1 ? "day" : "days"} (${hours} hours)`;
}

/** Presets offered in the settings-page <select>. The `publicViewDelayHours`
 *  setting is not limited to these: any whole number of days up to
 *  MAX_PUBLIC_VIEW_DELAY_DAYS is valid (the page's "Custom" entry), and the
 *  value stays in hours so districts already on 24/48/72 are untouched. */
export const PUBLIC_VIEW_DELAY_OPTIONS = [
  { value: "0", label: "Immediate — visible as soon as published" },
  ...[1, 2, 3, 7, 14].map((days) => ({
    value: String(days * HOURS_PER_DAY),
    label: `${formatDelayDays(days * HOURS_PER_DAY)} before the meeting`,
  })),
];

/** Valid delays are 0 (immediate) or a whole number of days, capped. Shared by
 *  the read clamp in getPublicViewDelayHours() and write validation. */
export function isValidDelayHours(n: number): boolean {
  return (
    Number.isInteger(n) &&
    n >= 0 &&
    n <= MAX_PUBLIC_VIEW_DELAY_DAYS * HOURS_PER_DAY &&
    n % HOURS_PER_DAY === 0
  );
}

/**
 * Offset (minutes) such that: local wall-clock time = UTC time + offset.
 * Computed by formatting `utcInstant` in `timeZone`, then reinterpreting
 * those digits as UTC and diffing against the original instant. Correct
 * across DST because the offset is looked up for that specific instant.
 */
function getUtcOffsetMinutes(utcInstant: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(utcInstant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return (asUtc - utcInstant.getTime()) / 60000;
}

/**
 * Converts a meeting's wall-clock `date` ("YYYY-MM-DD") + `time`
 * ("H:MM AM/PM") into the UTC instant it represents, in `timeZone`.
 * Returns null if either field fails to parse — callers decide the fallback.
 *
 * `timeZone` defaults to Central, which is what this assumed outright before
 * districts could choose. Every public-view path (the gate, the release time,
 * the countdown) now passes the district's own and leaves the default alone;
 * it survives for callers that predate the setting.
 */
export function getMeetingScheduledAt(
  date: string,
  time: string,
  timeZone: string = DEFAULT_TIME_ZONE
): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const match = time?.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return null;

  let hours = parseInt(match[1], 10);
  const minutes = parseInt(match[2], 10);
  if (hours < 1 || hours > 12 || minutes < 0 || minutes > 59) return null;
  const period = match[3].toUpperCase();
  if (period === "AM") {
    if (hours === 12) hours = 0;
  } else if (hours !== 12) {
    hours += 12;
  }

  const [y, mo, d] = date.split("-").map(Number);

  // First guess: treat the wall-clock digits as if they were already UTC.
  const naiveUtcGuess = Date.UTC(y, mo - 1, d, hours, minutes, 0);
  const offset1 = getUtcOffsetMinutes(new Date(naiveUtcGuess), timeZone);
  let utcMillis = naiveUtcGuess - offset1 * 60000;

  // Re-derive the offset from the corrected instant. naiveUtcGuess can be off
  // by up to ~6h from the real instant, which is enough to land on the wrong
  // side of a DST transition; a second pass converges (this only changes the
  // result within the ~1h transition window, twice a year).
  const offset2 = getUtcOffsetMinutes(new Date(utcMillis), timeZone);
  if (offset2 !== offset1) utcMillis = naiveUtcGuess - offset2 * 60000;

  return new Date(utcMillis);
}

/**
 * True when a PUBLISHED meeting is visible to `user`. Authenticated users
 * (any role) always see it immediately — the delay applies only when there
 * is no authenticated user. Callers must already know the meeting is
 * PUBLISHED; this does not replace DRAFT/REVIEW/role gating.
 *
 * `timeZone` is the district's (`resolveTimeZone()` of the `timeZone` setting):
 * "6:00 PM" on a meeting is the district's wall clock, so the delay counts back
 * from that instant, not from 6 PM Central. It is required, not defaulted, so a
 * caller cannot quietly go back to assuming Central — see getPublicViewGate()
 * in db/queries.ts for how the server paths get it.
 *
 * Fails open (true) if `meeting.time` can't be parsed — an edge case, not a
 * security boundary; failing closed would silently hide an already-
 * published meeting with no visible cause.
 */
export function isPubliclyVisible(
  meeting: { date: string; time: string },
  user: { id: string; role: string } | null,
  delayHours: number,
  timeZone: string,
): boolean {
  if (user) return true;
  if (!delayHours) return true;
  const scheduledAt = getMeetingScheduledAt(meeting.date, meeting.time, timeZone);
  if (!scheduledAt) return true;
  const visibleAt = scheduledAt.getTime() - delayHours * 60 * 60 * 1000;
  return Date.now() >= visibleAt;
}

/**
 * The instant an anonymous visitor can first open a PUBLISHED meeting, or null
 * when there is no hold: no delay, or a time that does not parse (the gate fails
 * open there). Null means "public as soon as it is published".
 *
 * Calls getMeetingScheduledAt() exactly as isPubliclyVisible() does, with the
 * same district zone, because this is what the gate enforces. A notice that
 * told a reporter a time the gate had not reached would send them to a 404.
 * Keep the two in step: a change to one is a change to the other.
 */
export function publicReleaseAt(
  meeting: { date: string; time: string },
  delayHours: number,
  timeZone: string,
): Date | null {
  if (!delayHours) return null;
  const scheduledAt = getMeetingScheduledAt(meeting.date, meeting.time, timeZone);
  if (!scheduledAt) return null;
  return new Date(scheduledAt.getTime() - delayHours * 3_600_000);
}

const COUNTDOWN_HOURS_LIMIT = 72;

/**
 * "46 hours" / "4 days" until a PUBLISHED meeting opens to the public, or null
 * when there is nothing to say: not published, no delay, an unparseable time,
 * or the release moment has passed.
 *
 * Counts hours up to three days and whole days beyond, always rounded up so the
 * wait is never understated. `timeZone` is the district's; the same
 * date/time is read in that zone as isPubliclyVisible() reads it, so the bar
 * and the gate name the same instant.
 */
export function publicReleaseCountdown(
  meeting: { status: string; date: string; time: string },
  delayHours: number,
  timeZone: string,
  now: number,
): string | null {
  if (meeting.status !== "PUBLISHED" || !delayHours) return null;
  const scheduledAt = getMeetingScheduledAt(meeting.date, meeting.time, timeZone);
  if (!scheduledAt) return null;
  const remainingMs = scheduledAt.getTime() - delayHours * 3_600_000 - now;
  if (remainingMs <= 0) return null;
  const hours = Math.ceil(remainingMs / 3_600_000);
  if (hours <= COUNTDOWN_HOURS_LIMIT) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  return `${Math.ceil(hours / HOURS_PER_DAY)} days`;
}
