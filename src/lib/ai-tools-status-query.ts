import "server-only";

import { and, desc, eq } from "drizzle-orm";

import type { TenantDatabase } from "@/lib/db/tenant-db";
import { agendaItems, jobs, meetingFeedback, meetings, sections } from "@/lib/db/schema";
import { parsePodcastScript } from "@/lib/podcast-types";
import type { AiToolsStatus, PodcastStatus, PodcastStep } from "@/lib/ai-tools-status";

/** Latest job for one podcast step, whatever state it ended in. */
async function latestJob(db: TenantDatabase, meetingId: string, step: PodcastStep) {
  return db.query.jobs.findFirst({
    where: and(
      eq(jobs.meetingId, meetingId),
      eq(jobs.type, "PODCAST"),
      eq(jobs.step, step)
    ),
    orderBy: [desc(jobs.createdAt)],
    columns: { status: true, completedAt: true, createdAt: true },
  });
}

/**
 * Where the podcast stands: script, audio, board access, and whichever run
 * touched it last. Returns null when the meeting does not exist.
 *
 * Reads the same rows the podcast page does — the script column, the audio
 * Drive id, and the PODCAST jobs — so the menu agrees with what the user sees
 * when they open the tool.
 */
async function loadPodcastStatus(
  db: TenantDatabase,
  meetingId: string
): Promise<PodcastStatus | null> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: {
      id: true,
      podcastScript: true,
      podcastAudioDriveId: true,
      podcastAudioVisibleToBoard: true,
    },
  });
  if (!meeting) return null;

  const [scriptJob, audioJob] = await Promise.all([
    latestJob(db, meetingId, "script"),
    latestJob(db, meetingId, "audio"),
  ]);

  const inFlight = (s?: string) => s === "PENDING" || s === "PROCESSING";

  // Audio is the later step, so it wins when both are somehow live.
  const running: PodcastStep | null = inFlight(audioJob?.status)
    ? "audio"
    : inFlight(scriptJob?.status)
      ? "script"
      : null;

  // A failure only counts while it is still the last word on that step — a
  // later success on the same step supersedes it, and `latestJob` already
  // returns only the most recent run.
  const failed: PodcastStep | null =
    audioJob?.status === "FAILED"
      ? "audio"
      : scriptJob?.status === "FAILED"
        ? "script"
        : null;

  // The most recent completion across both steps, so "shared on ..." reflects
  // the work rather than whenever the row was last touched.
  const completions = [audioJob?.completedAt, scriptJob?.completedAt]
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => b.getTime() - a.getTime());

  return {
    hasScript: parsePodcastScript(meeting.podcastScript) !== null,
    hasAudio: Boolean(meeting.podcastAudioDriveId),
    visibleToBoard: Boolean(meeting.podcastAudioVisibleToBoard),
    running,
    failed,
    lastActionAt: completions[0]?.toISOString() ?? null,
  };
}

/**
 * Every AI signal the Tools menu shows, in one pass.
 *
 * Summaries are counted rather than sampled: "12 of 40" is only meaningful
 * against the whole agenda, private items included, because the person reading
 * it is deciding whether the tool still has work to do.
 */
export async function loadAiToolsStatus(
  db: TenantDatabase,
  meetingId: string
): Promise<AiToolsStatus | null> {
  const podcast = await loadPodcastStatus(db, meetingId);
  if (!podcast) return null;

  const [review, items, meeting] = await Promise.all([
    db.query.meetingFeedback.findFirst({
      where: eq(meetingFeedback.meetingId, meetingId),
      columns: { generatedAt: true },
    }),
    db
      // itemSummary: this counter reports Summary Maker's progress, so it
      // must not count an item that merely carries a hand-typed Private note.
      .select({ itemSummary: agendaItems.itemSummary })
      .from(agendaItems)
      .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
      .where(eq(sections.meetingId, meetingId)),
    db.query.meetings.findFirst({
      where: eq(meetings.id, meetingId),
      columns: { aiSummaryVisibleToBoard: true },
    }),
  ]);

  return {
    review: { lastRunAt: review?.generatedAt?.toISOString() ?? null },
    summaries: {
      withSummary: items.filter((i) => (i.itemSummary ?? "").trim().length > 0).length,
      total: items.length,
      visibleToBoard: Boolean(meeting?.aiSummaryVisibleToBoard),
    },
    podcast,
  };
}
