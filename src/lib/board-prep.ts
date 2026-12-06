import "server-only";

import { and, desc, eq } from "drizzle-orm";
import { start } from "workflow/api";

import type { TenantDatabase } from "@/lib/db/tenant-db";
import { jobs, meetings, sections } from "@/lib/db/schema";
import {
  BOARD_PREP_STEPS,
  deriveBoardPrepStatus,
  type BoardPrepStatus,
} from "@/lib/board-prep-state";
import { meetingPublishWorkflow, type MeetingPublishPayload } from "@/ee";

export type { BoardPrepStatus };

/**
 * The board-prep run (src/ee/workflows/meeting-publish.ts): starting it, and
 * reading where it stands for Notify Board.
 *
 * Publishing starts it with sharing on; Notify Board's "Generate missing
 * summaries" starts it with sharing and the podcast off. Either way one SUMMARY
 * job row tracks it, and `loadBoardPrepStatus` is what lets the dialog say
 * "4 of 9" instead of letting someone attach a summary that is half written.
 */

type StartArgs = Omit<MeetingPublishPayload, "jobId">;

/**
 * Create the tracking row, then start the run. The row exists before the
 * workflow's first step runs, so a dialog opened a second later already sees
 * the run. If the start itself fails the row is closed as FAILED.
 */
export async function startBoardPrep(db: TenantDatabase, args: StartArgs): Promise<string> {
  const [job] = await db
    .insert(jobs)
    .values({
      meetingId: args.meetingId,
      type: "SUMMARY",
      step: BOARD_PREP_STEPS.summaries,
      status: "PENDING",
      payload: JSON.stringify({
        attachmentSummaries: args.attachmentSummaries,
        itemSummaries: args.itemSummaries,
        podcast: args.podcast,
        shareWithBoard: args.shareWithBoard,
        shareSummary: args.shareSummary,
        sharePodcast: args.sharePodcast,
      }),
    })
    .returning({ id: jobs.id });

  try {
    await start(meetingPublishWorkflow, [{ ...args, jobId: job.id }]);
  } catch (err) {
    await db
      .update(jobs)
      .set({
        status: "FAILED",
        completedAt: new Date(),
        errorMessage: err instanceof Error ? err.message : String(err),
      })
      .where(eq(jobs.id, job.id));
    throw err;
  }
  return job.id;
}

export async function loadBoardPrepStatus(
  db: TenantDatabase,
  meetingId: string
): Promise<BoardPrepStatus | null> {
  const [meeting, sectionRows, prepJob, podcastJob] = await Promise.all([
    db.query.meetings.findFirst({
      where: eq(meetings.id, meetingId),
      columns: {
        aiSummaryVisibleToBoard: true,
        podcastAudioVisibleToBoard: true,
        podcastAudioDriveId: true,
      },
    }),
    db.query.sections.findMany({
      where: eq(sections.meetingId, meetingId),
      columns: { isPrivate: true },
      with: {
        items: {
          columns: {
            isPrivate: true,
            itemSummary: true,
            recommendedActionType: true,
            description: true,
            aiSummary: true,
          },
          with: { attachments: { columns: { id: true } } },
        },
      },
    }),
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, meetingId), eq(jobs.type, "SUMMARY")),
      orderBy: [desc(jobs.createdAt)],
      columns: { status: true, step: true, payload: true, createdAt: true, startedAt: true },
    }),
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, meetingId), eq(jobs.type, "PODCAST")),
      orderBy: [desc(jobs.createdAt)],
      columns: { status: true, step: true, createdAt: true, startedAt: true },
    }),
  ]);
  if (!meeting) return null;
  return deriveBoardPrepStatus({
    meeting,
    sections: sectionRows,
    prepJob,
    podcastJob,
    now: Date.now(),
  });
}
