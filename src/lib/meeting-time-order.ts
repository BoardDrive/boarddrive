/**
 * Client-safe twin of the SQL sort key in `src/lib/db/meeting-order.ts`:
 * a meeting's free-text `time` ("7:00 PM", "19:00") as minutes past midnight,
 * or null when it does not parse.
 */
export function meetingTimeMinutes(time: string | null | undefined): number | null {
  const m = time?.match(/^\s*(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const twelveHour = /\d\s*[ap]\.?m/i.test(time!);
  const pm = /\d\s*p\.?m/i.test(time!);
  return (Number(m[1]) % (twelveHour ? 12 : 24)) * 60 + Number(m[2]) + (pm ? 720 : 0);
}

/** Sort comparator: by date, then time; unparseable times last either way. */
export function compareMeetingsChronologically(
  a: { date: string; time?: string | null },
  b: { date: string; time?: string | null },
  direction: "asc" | "desc" = "asc",
): number {
  const sign = direction === "asc" ? 1 : -1;
  const byDate = a.date.localeCompare(b.date);
  if (byDate !== 0) return sign * byDate;
  const ta = meetingTimeMinutes(a.time);
  const tb = meetingTimeMinutes(b.time);
  if (ta === tb) return 0;
  if (ta === null) return 1;
  if (tb === null) return -1;
  return sign * (ta - tb);
}
