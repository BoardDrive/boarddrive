import { resolveTimeZone } from "@/lib/time-zones";

/**
 * "2026-10-14 at 1052am" — when a file was exported, in the district's time
 * zone, so a printed or saved copy can be told from a newer one. No colons:
 * they are not legal in a Windows filename.
 */
export function exportedStamp(now: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: resolveTimeZone(timeZone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const meridiem = get("dayPeriod").toLowerCase();
  return `${get("year")}-${get("month")}-${get("day")} at ${get("hour")}${get("minute")}${meridiem}`;
}

/**
 * A minutes download's filename: `2026-09-14-Minutes (exported 2026-10-14 at
 * 1052am).pdf`. Shared by the Word and PDF routes so both name the file alike.
 */
export function minutesExportFileName(
  meetingDate: string,
  extension: "docx" | "pdf",
  now: Date,
  timeZone: string,
): string {
  return `${meetingDate}-Minutes (exported ${exportedStamp(now, timeZone)}).${extension}`;
}
