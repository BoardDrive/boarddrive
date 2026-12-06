/**
 * Meeting times are STORED as 12-hour wall-clock strings ("7:00 PM") and
 * EDITED through `<input type="time">`, which only speaks 24-hour ("19:00").
 * These two convert between the pair.
 *
 * The stored shape is load-bearing, not a display choice: `getMeetingScheduledAt`
 * in public-visibility.ts parses it with the same `H:MM AM/PM` regex to decide
 * when a published agenda becomes visible to the public. A value these
 * functions would not produce fails that parse, and the meeting falls back to
 * visible-immediately.
 *
 * Pure and dependency-free, so this is safe to import from "use client"
 * components and from server code alike. It exists because the identical pair
 * had been copy-pasted into three editors (the agenda builder, the dashboard
 * and the meeting settings page) and the signup wizard was about to make four.
 */

/**
 * "7:00 PM" → "19:00". Empty string for anything that does not parse.
 *
 * The range check is not redundant with the regex, which accepts any one- or
 * two-digit hour: "25:00 PM" used to sail through and come back "37:00". Not
 * reachable from `<input type="time">`, but this now also reads values off the
 * wire, and `getMeetingScheduledAt` applies exactly this bound — a string it
 * would reject should not survive a round trip through here either.
 */
export function timeTo24h(time12h: string): string {
  if (!time12h) return "";
  const match = time12h.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (!match) return "";
  let hours = parseInt(match[1]);
  const minutes = match[2];
  if (hours < 1 || hours > 12 || Number(minutes) > 59) return "";
  const period = match[3].toUpperCase();
  if (period === "AM") {
    if (hours === 12) hours = 0;
  } else {
    if (hours !== 12) hours += 12;
  }
  return `${hours.toString().padStart(2, "0")}:${minutes}`;
}

/** "19:00" → "7:00 PM". Empty string in, empty string out. */
export function timeTo12h(time24h: string): string {
  if (!time24h) return "";
  const [h, m] = time24h.split(":").map(Number);
  const period = h >= 12 ? "PM" : "AM";
  const hours = h % 12 || 12;
  return `${hours}:${m.toString().padStart(2, "0")} ${period}`;
}
