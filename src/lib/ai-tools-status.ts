/**
 * Where each AI tool stands, for the Tools menu's second line.
 *
 * The podcast is three steps, not one — write a script, turn it into audio,
 * then let the board hear it — and the row is far more useful naming the step
 * that is outstanding than repeating what the tool is. All three states are
 * already recorded: `podcast_script` and `podcast_audio_drive_id` on the
 * meeting, `podcast_audio_visible_to_board` for the switch in this same menu,
 * and the `jobs` table for runs in flight and their completion times.
 *
 * Plain module, no server-only deps: the Tools menu is a client component.
 */

/** Which of the three steps a run is working on, when one is running. */
export type PodcastStep = "script" | "audio";

export interface PodcastStatus {
  hasScript: boolean;
  hasAudio: boolean;
  visibleToBoard: boolean;
  /** A run in flight, if any. */
  running: PodcastStep | null;
  /** The most recent run that failed and has not since succeeded. */
  failed: PodcastStep | null;
  /** When the last step finished, ISO. Null when nothing has completed. */
  lastActionAt: string | null;
}

export const EMPTY_PODCAST_STATUS: PodcastStatus = {
  hasScript: false,
  hasAudio: false,
  visibleToBoard: false,
  running: null,
  failed: null,
  lastActionAt: null,
};

/** "Aug 18" — same shorthand the other rows use. */
function shortStamp(iso: string | null): string | null {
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

/**
 * The row's second line: the next step to take, or where it finished.
 *
 * Returns null when there is nothing to say — the caller then falls back to
 * the tool's standing description, so a district that has never touched the
 * podcast still reads an explanation rather than an instruction.
 *
 * Order matters. A run in flight outranks everything, because whatever the
 * state was a moment ago is already being changed. A failure outranks the
 * steps because "generate the audio" is unhelpful advice when the last attempt
 * to do exactly that just failed.
 */
export function describePodcastStatus(s: PodcastStatus | null): string | null {
  if (!s) return null;

  if (s.running === "script") return "Writing the script now…";
  if (s.running === "audio") return "Generating audio now…";
  if (s.failed === "script") return "Script run failed — try again";
  if (s.failed === "audio") return "Audio run failed — try again";

  if (!s.hasScript) return null;
  if (!s.hasAudio) return "Script ready — generate audio";
  if (!s.visibleToBoard) return "Audio ready — share it below";

  const stamp = shortStamp(s.lastActionAt);
  return stamp ? `Shared with the board · ${stamp}` : "Shared with the board";
}

/** The quality review is one row per meeting, regenerated in place. */
export interface ReviewStatus {
  /** When the review was last generated, ISO. Null when never run. */
  lastRunAt: string | null;
}

/** Per-item AI summaries, counted across the agenda. */
export interface SummaryStatus {
  /** Items carrying a summary. */
  withSummary: number;
  /** Items on the agenda at all. */
  total: number;
  /** Whether the board can see them — the switch in this same menu. */
  visibleToBoard: boolean;
}

/** Everything the menu's AI column needs, in one round trip. */
export interface AiToolsStatus {
  review: ReviewStatus;
  summaries: SummaryStatus;
  podcast: PodcastStatus;
}

/** "Last run Aug 5", or null when it has never been run. */
export function describeReviewStatus(r: ReviewStatus | null): string | null {
  if (!r) return null;
  const stamp = shortStamp(r.lastRunAt);
  return stamp ? `Last run ${stamp}` : null;
}

/**
 * "Summaries on 12 of 40 items" — the same shape the capture row uses, because
 * it answers the same question: how much of the agenda is covered.
 */
export function describeSummaryStatus(s: SummaryStatus | null): string | null {
  if (!s || s.total === 0 || s.withSummary === 0) return null;
  if (s.withSummary >= s.total) return `Summaries on all ${s.total} items`;
  return `Summaries on ${s.withSummary} of ${s.total} items`;
}
