/**
 * Which meeting an emailed item goes on.
 *
 * With no word from the sender it is the soonest open one, as it always was.
 * "Add this to the October 14 meeting" or "put it on the special meeting" names
 * another, and the model reports those words (`meetingDate`, `meetingHint`) the
 * same way it reports a section: as strings this module checks against the
 * meetings that are really open. It cannot name a meeting that is not in
 * `candidates`, so the worst a forged or confused email can do is pick among
 * meetings the sender could have edited by hand anyway.
 *
 * A date the sender named that no open meeting has is a REJECTION, not a
 * fallback. Falling back to the soonest meeting would answer "put it on the
 * May 12 agenda" — already published, or not created yet — by quietly adding it
 * to a different meeting, and the confirmation would be the only place anyone
 * found out. A title hint that matches nothing is softer: "the regular meeting"
 * is not a claim a date can falsify, so it takes the soonest and says so.
 *
 * A date that two open meetings share is not an answer on its own. The title
 * (or time) the sender gave decides between them; when it cannot, that is a
 * rejection too (`ambiguous`), for the same reason as a date that matches
 * nothing.
 */
import { matchSection, type MatchableSection } from "./sections";

interface CandidateMeeting extends MatchableSection {
  id: string;
  date: string;
  /** As stored: free text, "7:00 PM" in practice. Optional so callers that
   *  never had two meetings on a day need not supply it. */
  time?: string | null;
}

type MeetingResolution<T extends CandidateMeeting> =
  | { kind: "found"; meeting: T; usedFallback: boolean }
  | { kind: "not_found"; date: string }
  | { kind: "ambiguous"; date: string; meetings: T[] };

/**
 * Minutes past midnight for a clock time written the way people write one —
 * "7:00 PM", "7pm", "5:30 p.m.", "19:00" — or null when there is none. Used
 * only to tell apart meetings that share a date, so it reads the first time
 * in the text and ignores everything else.
 */
export function clockMinutes(text: string | null | undefined): number | null {
  if (!text) return null;
  const m = /\b(\d{1,2})(?::(\d{2}))?\s*(a\.?\s?m\.?|p\.?\s?m\.?)?(?![\d/-])/i.exec(text);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const meridiem = m[3]?.toLowerCase().replace(/[^ap]/g, "");
  // A bare number with neither minutes nor am/pm ("the 13th", "item 4") is not
  // a time.
  if (!m[2] && !meridiem) return null;
  if (minute > 59 || hour > 23) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    if (meridiem === "p" && hour !== 12) hour += 12;
    if (meridiem === "a" && hour === 12) hour = 0;
  }
  return hour * 60 + minute;
}

/**
 * Date words: months, weekdays, day numbers, "next", "today". The model often
 * copies the date along with the title ("the October 13 regular meeting"), and
 * between meetings that share a date those words can only add noise. Every
 * other word the sender used counts, "meeting" included: it is what tells
 * "Board Meeting" from "Board Workshop".
 */
const DATE_WORDS =
  /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|next|this|\d+(?:st|nd|rd|th)?)\b/gi;

function titleWords(hint: string): string | null {
  return hint.replace(DATE_WORDS, " ").replace(/\s+/g, " ").trim() || null;
}

/** A title the sender gave word for word wins first ("Special Meeting" next to
 *  "Special Board Meeting"); otherwise every word but the date counts. */
function matchTitle<T extends CandidateMeeting>(hint: string, meetings: T[]): T | null {
  const exact = matchSection(hint, meetings);
  if (exact?.tier === "exact") return exact.section;
  return matchSection(titleWords(hint), meetings)?.section ?? null;
}

/** The one meeting among `onDate` the sender's words single out, or null. */
function pickOnDate<T extends CandidateMeeting>(hint: string | null, onDate: T[]): T | null {
  if (!hint) return null;
  const byTitle = matchTitle(hint, onDate);
  if (byTitle) return byTitle;
  // Same title twice on one day (a 5:30 closed session and the 7:00 open
  // meeting, both "Regular Board Meeting"): the time is all that differs.
  const wanted = clockMinutes(hint);
  if (wanted === null) return null;
  const atTime = onDate.filter((m) => clockMinutes(m.time) === wanted);
  return atTime.length === 1 ? atTime[0] : null;
}

/**
 * `candidates` must be ordered soonest first — the default is `candidates[0]` —
 * and non-empty; the caller has already rejected "no open meeting".
 */
export function resolveMeeting<T extends CandidateMeeting>(
  candidates: T[],
  named: { date?: string | null; hint?: string | null }
): MeetingResolution<T> {
  const soonest = candidates[0];
  const date = named.date ?? null;
  const hint = named.hint?.trim() || null;

  if (date) {
    const onDate = candidates.filter((m) => m.date === date);
    if (onDate.length === 0) return { kind: "not_found", date };
    if (onDate.length === 1) return { kind: "found", meeting: onDate[0], usedFallback: false };
    // Two meetings on one day (a work session before the regular meeting). The
    // date says "one of these", not which: the title or time decides, and when
    // neither does the email is refused rather than put on the earlier one.
    // Defaulting to the earlier is how an item the sender addressed to the
    // regular meeting ended up on the work session with a confirmation that
    // said nothing was wrong.
    const picked = pickOnDate(hint, onDate);
    if (picked) return { kind: "found", meeting: picked, usedFallback: false };
    return { kind: "ambiguous", date, meetings: onDate };
  }

  if (hint) {
    const byTitle = matchTitle(hint, candidates);
    if (byTitle) return { kind: "found", meeting: byTitle, usedFallback: false };
    return { kind: "found", meeting: soonest, usedFallback: true };
  }

  return { kind: "found", meeting: soonest, usedFallback: false };
}
