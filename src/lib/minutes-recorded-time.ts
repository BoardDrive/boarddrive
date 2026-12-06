/**
 * Rendering `itemMinutes.votedAt` / `sectionMinutes.votedAt` — the time the
 * board acted on an item, shown beside the roll call and motion grids so a
 * secretary can see when the vote she is looking at was actually taken.
 *
 * Plain module, no server-only deps: both the live Minutes Mode panel and the
 * Minutes Review page are client components and must format this the same way,
 * or the same vote reads as two different times on two screens.
 */

import { getMeetingScheduledAt } from "@/lib/public-visibility";
import { DEFAULT_TIME_ZONE } from "@/lib/time-zones";

/**
 * How far past midnight a vote still counts as part of the meeting it was
 * taken at. A board that sits until 12:20 AM is still sitting at the same
 * meeting, and its last motions have to keep their times — both to be stamped
 * at all, and to print in the minutes rather than being suppressed as a
 * next-day entry.
 */
const MEETING_DAY_GRACE_HOURS = 6;

/**
 * Is `instant` inside the meeting's own day — midnight to midnight in the
 * district's timezone, plus the grace hours above?
 *
 * This is the one definition of "the meeting day", used both to decide whether
 * to stamp a time and whether a stored one may be shown plainly. They have to
 * agree: a rule that stamps a 12:15 AM vote but then prints it as a next-day
 * entry is worse than either rule alone.
 */
export function isWithinMeetingDay(
  instant: Date,
  meetingDate: string | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE
): boolean {
  if (!meetingDate) return false;
  const midnight = getMeetingScheduledAt(meetingDate, "12:00 AM", timeZone);
  if (!midnight) return false;
  // 24h + grace as fixed milliseconds. A DST day is 23 or 25 hours long, so
  // the window is an hour short or long twice a year — immaterial against a
  // six-hour grace, and it keeps this free of a second offset lookup.
  const end = midnight.getTime() + (24 + MEETING_DAY_GRACE_HOURS) * 3_600_000;
  const t = instant.getTime();
  return t >= midnight.getTime() && t < end;
}

export interface RecordedTime {
  /** "6:04 PM" on the meeting's own day, "Sep 15, 9:12 AM" otherwise. */
  text: string;
  /**
   * The vote was recorded on a different calendar day than the meeting —
   * almost always a motion first ticked during review, not a vote taken at
   * that hour. The caller shows the date and tones the value down rather than
   * printing a bare time that reads as the moment the gavel fell.
   */
  offMeetingDay: boolean;
}

// Built per call rather than hoisted: the zone is the district's now, and a
// module-level formatter would bake the first district a process served into
// every later one's times.
function timeFormatter(timeZone: string, withDate: boolean): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    ...(withDate ? { month: "short" as const, day: "numeric" as const } : {}),
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * @param votedAt   the stored timestamp, or null when nothing has been voted
 * @param meetingDate the meeting's own `YYYY-MM-DD`, used only to decide
 *                    whether a bare time would be misleading
 *
 * Returns null when there is nothing to show — an item with notes but no
 * votes has no time, and saying so is better than inventing one.
 */
export function formatRecordedAt(
  votedAt: string | Date | null | undefined,
  meetingDate: string | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE
): RecordedTime | null {
  if (!votedAt) return null;
  const at = votedAt instanceof Date ? votedAt : new Date(votedAt);
  if (Number.isNaN(at.getTime())) return null;

  const offMeetingDay = !isWithinMeetingDay(at, meetingDate, timeZone);
  return {
    text: timeFormatter(timeZone, offMeetingDay).format(at),
    offMeetingDay,
  };
}

/**
 * The `HH:MM` an `<input type="time">` wants, in the district's timezone, or
 * "" when there is no time to edit.
 */
export function toTimeInputValue(
  votedAt: string | Date | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE
): string {
  if (!votedAt) return "";
  const at = votedAt instanceof Date ? votedAt : new Date(votedAt);
  if (Number.isNaN(at.getTime())) return "";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    hour: "2-digit",
    minute: "2-digit",
  }).format(at);
}

/**
 * The reverse: a corrected `HH:MM` typed by the secretary, read as wall-clock
 * time on the meeting's own date, back to the instant to store.
 *
 * Correcting a time always moves it onto the meeting date — that is the whole
 * point of the correction, since the times most worth fixing are the ones a
 * later edit stamped on the wrong day.
 *
 * Delegates the timezone arithmetic to getMeetingScheduledAt(), which already
 * converges across a DST transition; this only reshapes 24-hour digits into
 * the "H:MM AM/PM" that function parses.
 */
export function timeInputToInstant(
  hhmm: string,
  meetingDate: string | null | undefined,
  timeZone: string = DEFAULT_TIME_ZONE
): Date | null {
  if (!meetingDate) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const hours24 = Number(m[1]);
  const minutes = Number(m[2]);
  if (hours24 > 23 || minutes > 59) return null;

  const period = hours24 < 12 ? "AM" : "PM";
  const hours12 = hours24 % 12 === 0 ? 12 : hours24 % 12;
  return getMeetingScheduledAt(
    meetingDate,
    `${hours12}:${String(minutes).padStart(2, "0")} ${period}`,
    timeZone
  );
}

/**
 * Should the footer show a spinner in the slot the time will occupy?
 *
 * The save is debounced and then round-trips, so between the first tap and the
 * time appearing the footer would otherwise sit empty for about a second — long
 * enough for a secretary mid-roll-call to think nothing happened.
 *
 * Deliberately narrow, because a spinner that never resolves is worse than no
 * spinner: only when a stamp is actually coming. Off the meeting day the server
 * will write nothing, and a failed save has nothing left to wait for.
 */
export function isRecordingPending(args: {
  /** The stored `votedAt`, if one has come back. */
  stored: string | Date | null | undefined;
  /** Has anything vote-bearing been marked on this item? */
  hasVotes: boolean;
  /** The last save for this item failed. */
  saveFailed: boolean;
  meetingDate: string | null | undefined;
  timeZone?: string;
  now?: Date;
}): boolean {
  const { stored, hasVotes, saveFailed, meetingDate, timeZone, now = new Date() } = args;
  if (stored || !hasVotes || saveFailed) return false;
  return isWithinMeetingDay(now, meetingDate, timeZone);
}
