/**
 * Minutes status — the shape returned by GET /api/meetings/[id]/minutes-status,
 * shared by that route and the Tools menu that renders it.
 *
 * Plain module, no server-only deps: the Tools menu is a client component.
 *
 * The four stages the help topics teach (capture → draft → edit → approve)
 * collapse to three states here, because capture and edit are not separable
 * from the data: Minutes Mode and the Minutes Editor write the same
 * `itemMinutes` / `sectionMinutes` rows. So `notes` covers both, and the two
 * menu rows that open those surfaces read the same counter from different
 * angles — "12 of 40 items" while you're still filling it in, "last edited
 * Tuesday" once you are correcting it.
 */

import type { MinutesFinishIn } from "@/lib/minutes/finish-in";

/** Nothing generated, a run in flight, a finished run, or a failed one. */
export type AiMinutesState = "none" | "running" | "ready" | "failed";

export interface MinutesStatus {
  /**
   * Notes captured against the agenda. One counter for Minutes Mode and the
   * Minutes Editor — they share storage.
   */
  notes: {
    /** Items with notes or a motion recorded. */
    withContent: number;
    /** Every agenda item on the meeting, private ones included. */
    total: number;
    /** Most recent write to any item's or section's minutes. */
    lastUpdatedAt: string | null;
    /**
     * First item still empty, for Minutes Mode — which shows private items, so
     * this target ignores privacy.
     */
    resumeItemId: string | null;
    /**
     * First item still empty that the Minutes Editor actually renders. The
     * editor filters private sections and private items, so a private item can
     * be the capture target while being unreachable in the editor; resolving
     * the two targets separately keeps each link landing somewhere real.
     */
    resumeEditItemId: string | null;
  };
  ai: {
    state: AiMinutesState;
    /** Completion time of the last successful run. */
    generatedAt: string | null;
  };
  approved: {
    fileId: string | null;
    fileName: string | null;
    uploadedAt: string | null;
    /** Who filed it, for "uploaded by …" on the minutes page. */
    uploadedByName: string | null;
  };
  /**
   * Step 3, where the draft is finished: the district's choice (Settings ›
   * Minutes Tools) and when it was done — the document finalized in BoardDrive,
   * or the first Google Doc export. Null while it has not been.
   */
  finish: {
    mode: MinutesFinishIn;
    doneAt: string | null;
  };
  /**
   * Date of the next meeting on the calendar after this one, YYYY-MM-DD — the
   * meeting where these minutes get approved. Null when none is scheduled.
   */
  laterMeetingDate: string | null;
}

/** Every meeting starts here, and this is what the menu renders before the fetch lands. */
export const EMPTY_MINUTES_STATUS: MinutesStatus = {
  notes: {
    withContent: 0,
    total: 0,
    lastUpdatedAt: null,
    resumeItemId: null,
    resumeEditItemId: null,
  },
  ai: { state: "none", generatedAt: null },
  approved: { fileId: null, fileName: null, uploadedAt: null, uploadedByName: null },
  finish: { mode: "app", doneAt: null },
  laterMeetingDate: null,
};

/**
 * True when a minutes row holds anything worth counting. Notes are HTML from
 * the rich-text editor, so an "empty" row is routinely `<p></p>`.
 *
 * Votes, mover/seconder, and the motion result count too: Minutes Mode and the
 * review editor treat those as recorded motion, and a roll-call item is minuted
 * by filling in the attendance grid alone — treating either as empty would park
 * the "resume here" link on work that is already done.
 */
export function hasMinutesContent(row: {
  notes?: string | null;
  motionText?: string | null;
  motionByUserId?: string | null;
  secondedByUserId?: string | null;
  votes?: unknown;
  motionResult?: string | null;
}): boolean {
  const notes = (row.notes ?? "").replace(/<[^>]+>/g, "").trim();
  if (notes.length > 0) return true;
  if ((row.motionText ?? "").trim().length > 0) return true;
  if (row.motionByUserId || row.secondedByUserId) return true;
  if (row.motionResult) return true;
  return (
    typeof row.votes === "object" &&
    row.votes !== null &&
    Object.keys(row.votes).length > 0
  );
}

/**
 * "Aug 5", or "Aug 5, 2025" once it isn't this year. Menu rows are narrow and
 * the year is noise on the recent dates that make up nearly all of them.
 */
export function formatMinutesStamp(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}
