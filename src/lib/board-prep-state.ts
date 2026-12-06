/**
 * The board-prep run's shared vocabulary, and the pure decision of where it
 * stands.
 *
 * The run (src/ee/workflows/meeting-publish.ts) reports its phase into one
 * SUMMARY job row: `jobs.step` is "summaries" while it fills attachment and
 * item summaries, "podcast" once it moves on. `deriveBoardPrepStatus` turns
 * that row, the podcast's own job row and the agenda into what Notify Board
 * shows — kept free of I/O so the rules that lock and unlock the summary are
 * tested (board-prep-state.test.ts), and so the workflow can import the step
 * names without importing the module that starts it.
 */
import { countWords, recommendForSummary } from "@/lib/summary-recommendation";
import type { RecommendedActionType } from "@/lib/types";

export const BOARD_PREP_STEPS = { summaries: "summaries", podcast: "podcast" } as const;

/**
 * A run still PENDING/PROCESSING after this long is treated as dead. A crashed
 * workflow never closes its row, and without a cut-off it would hold the
 * summary box locked forever. A full run is attachment summaries, item
 * summaries and podcast audio — minutes, not the better part of an hour.
 */
export const BOARD_PREP_STALE_AFTER_MS = 45 * 60 * 1000;

interface JobRow {
  status: string;
  step: string | null;
  createdAt: Date;
  startedAt: Date | null;
}

export interface BoardPrepInput {
  meeting: {
    aiSummaryVisibleToBoard: boolean | null;
    podcastAudioVisibleToBoard: boolean | null;
    podcastAudioDriveId: string | null;
  };
  sections: Array<{
    isPrivate: boolean | null;
    items: Array<{
      isPrivate: boolean | null;
      itemSummary: string | null;
      recommendedActionType: RecommendedActionType;
      /** Public description and Private note, for the recommendation rule's word counts. */
      description?: string | null;
      aiSummary?: string | null;
      attachments: unknown[];
    }>;
  }>;
  /** Latest SUMMARY job for the meeting, with its JSON payload. */
  prepJob: (JobRow & { payload: string }) | undefined;
  /** Latest PODCAST job for the meeting. */
  podcastJob: JobRow | undefined;
  now: number;
}

export interface BoardPrepStatus {
  summaries: {
    /** Items the run would summarize: open session, not roll call, with an attachment or a long note/description. */
    recommended: number;
    /** Of those, how many have a summary. */
    recommendedDone: number;
    /** Any item with a summary at all — what the PDF would contain. */
    withSummary: number;
    running: boolean;
    shared: boolean;
    /** The last tracked run failed outright (not per-item misses). */
    lastRunFailed: boolean;
  };
  podcast: {
    hasAudio: boolean;
    shared: boolean;
    /** "queued" = a board-prep run will reach the podcast after the summaries. */
    running: "queued" | "script" | "audio" | null;
    failed: boolean;
  };
}

function hasText(value: string | null | undefined): boolean {
  if (!value) return false;
  return value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").trim().length > 0;
}

function inFlight(job: JobRow | undefined, now: number): boolean {
  if (!job || (job.status !== "PENDING" && job.status !== "PROCESSING")) return false;
  return now - (job.startedAt ?? job.createdAt).getTime() < BOARD_PREP_STALE_AFTER_MS;
}

export function deriveBoardPrepStatus(input: BoardPrepInput): BoardPrepStatus {
  const { meeting, prepJob, podcastJob, now } = input;
  const allItems = input.sections.flatMap((s) =>
    s.items.map((i) => ({ ...i, sectionPrivate: s.isPrivate }))
  );
  // Same rule the run uses to pick what it fills (findItemsToSummarize).
  const recommended = allItems.filter(
    (i) =>
      !i.sectionPrivate &&
      !i.isPrivate &&
      recommendForSummary({
        attachmentCount: i.attachments.length,
        recommendedActionType: i.recommendedActionType,
        descriptionWords: countWords(i.description),
        privateNoteWords: countWords(i.aiSummary),
      })
  );

  const prepLive = inFlight(prepJob, now);
  let prepWantsPodcast = false;
  try {
    prepWantsPodcast = Boolean(prepJob && JSON.parse(prepJob.payload).podcast);
  } catch {
    prepWantsPodcast = false;
  }
  const hasAudio = Boolean(meeting.podcastAudioDriveId);
  const podcastLive = inFlight(podcastJob, now);
  const running: BoardPrepStatus["podcast"]["running"] = podcastLive
    ? podcastJob!.step === "audio"
      ? "audio"
      : "script"
    : prepLive && prepWantsPodcast && !hasAudio
      ? "queued"
      : null;

  return {
    summaries: {
      recommended: recommended.length,
      recommendedDone: recommended.filter((i) => hasText(i.itemSummary)).length,
      withSummary: allItems.filter((i) => hasText(i.itemSummary)).length,
      running: prepLive && prepJob!.step === BOARD_PREP_STEPS.summaries,
      shared: Boolean(meeting.aiSummaryVisibleToBoard),
      lastRunFailed: prepJob?.status === "FAILED",
    },
    podcast: {
      hasAudio,
      shared: Boolean(meeting.podcastAudioVisibleToBoard),
      running,
      failed: !running && podcastJob?.status === "FAILED",
    },
  };
}
