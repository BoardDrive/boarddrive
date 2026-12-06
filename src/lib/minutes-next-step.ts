/**
 * Which row of the Tools menu's minutes cycle the user most likely wants now,
 * from where the meeting sits on the calendar and how far the minutes have got.
 * Pure — the menu supplies today's date, so this reads the same in a test.
 *
 * It only hints. Every row stays clickable except step 3, which is gated on the
 * draft having actually been finished (see the menu).
 */
export type MinutesStepId = "capture" | "edit-minutes" | "finalize-minutes";

export interface MinutesNextStep {
  /** The row to point at, or null when nothing is pressing. */
  next: MinutesStepId | null;
  /** Rows whose moment has passed — greyed, still clickable. */
  muted: MinutesStepId[];
}

/** How long after the meeting the menu keeps pointing at a step. */
export const NUDGE_WINDOW_DAYS = 60;

/** Whole days from `from` to `to` (both YYYY-MM-DD); negative when `to` is earlier. */
function daysBetween(from: string, to: string): number {
  const ms = new Date(to + "T00:00:00").getTime() - new Date(from + "T00:00:00").getTime();
  return Math.round(ms / 86_400_000);
}

export function minutesNextStep(args: {
  /** Meeting date, YYYY-MM-DD. */
  meetingDate: string;
  /** Today, YYYY-MM-DD, in the viewer's own time zone. */
  today: string;
  /** The draft has been finalized or exported (step 3 done). */
  finished: boolean;
  /** Approved minutes are on file. */
  approvedUploaded: boolean;
}): MinutesNextStep {
  const { meetingDate, today, finished, approvedUploaded } = args;
  // YYYY-MM-DD strings order the same way the dates do.
  const phase = meetingDate > today ? "before" : meetingDate === today ? "day" : "after";

  // Approved copy filed: the cycle is over. Every step is behind you, so all
  // three grey out — Finalize stays clickable (it opens the finished record).
  if (approvedUploaded) return { next: null, muted: ["capture", "edit-minutes", "finalize-minutes"] };

  // Past the window nothing is pressing any more, so stop pointing — the rows
  // still grey out for the steps that are behind you.
  const stale = daysBetween(meetingDate, today) > NUDGE_WINDOW_DAYS;

  // Once the draft has moved to step 3, capturing and drafting are behind you
  // whatever the calendar says, and the pointer stays on Finalize until the
  // approved copy is filed — it is the document being worked on in that stretch,
  // not the upload, which is a click you make once at the end.
  if (finished) {
    return { next: stale ? null : "finalize-minutes", muted: ["capture", "edit-minutes"] };
  }
  if (phase === "day") return { next: "capture", muted: [] };
  if (phase === "after") return { next: stale ? null : "edit-minutes", muted: ["capture"] };
  return { next: null, muted: [] };
}

/** Today's date in the viewer's time zone, as YYYY-MM-DD. */
export function localToday(now: Date = new Date()): string {
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${m}-${d}`;
}
