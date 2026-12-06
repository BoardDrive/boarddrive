import { asc, desc, sql, type SQL } from "drizzle-orm";
import { meetings } from "@/lib/db/schema";

/**
 * `meetings.time` is free text ("7:00 PM", sometimes "19:00"), so ordering by
 * the column itself sorts "10:00 AM" before "9:00 AM" and every PM after every
 * AM only by accident. This reads it as minutes past midnight instead. A time
 * that does not parse yields NULL and sorts after every parsed one, in either
 * direction. Mirrors `meetingTimeMinutes()` in `src/lib/meeting-time-order.ts`.
 */
const minutesPastMidnight = sql<number | null>`(CASE
  WHEN ${meetings.time} ~ '^\\s*\\d{1,2}:\\d{2}' THEN
    (substring(${meetings.time} from '^\\s*(\\d{1,2}):')::int
      % CASE WHEN ${meetings.time} ~* '\\d\\s*[ap]\\.?m' THEN 12 ELSE 24 END) * 60
    + substring(${meetings.time} from '^\\s*\\d{1,2}:(\\d{2})')::int
    + CASE WHEN ${meetings.time} ~* '\\d\\s*p\\.?m' THEN 720 ELSE 0 END
END)`;

/**
 * Chronological order: by date, then by the meeting's time on that date —
 * not by which row was created first. `desc` reverses both, so the later of
 * two same-day meetings comes first in a newest-first list.
 */
export function meetingChronologicalOrder(direction: "asc" | "desc"): SQL[] {
  return direction === "asc"
    ? [asc(meetings.date), sql`${minutesPastMidnight} ASC NULLS LAST`]
    : [desc(meetings.date), sql`${minutesPastMidnight} DESC NULLS LAST`];
}
