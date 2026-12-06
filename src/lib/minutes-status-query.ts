import "server-only";

import { and, asc, desc, eq, gt } from "drizzle-orm";

import type { TenantDatabase } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { getMinutesFinishIn } from "@/lib/settings";
import {
  itemMinutes,
  jobs,
  meetings,
  minutesFiles,
  minutesFinalized,
  minutesGoogleDocs,
  sectionMinutes,
  sections,
} from "@/lib/db/schema";
import {
  hasMinutesContent,
  type AiMinutesState,
  type MinutesStatus,
} from "@/lib/minutes-status";
import { isAbandonedMinutesJob } from "@/lib/minutes-job-staleness";

/**
 * Derive the Tools-menu minutes status for a meeting. Shared by the dedicated
 * status route and /edit-data so the editor can seed the menu without a second
 * round-trip after the page is already interactive.
 */
export async function loadMinutesStatus(
  db: TenantDatabase,
  meetingId: string
): Promise<MinutesStatus | null> {
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, meetingId),
    columns: { id: true, date: true },
  });
  if (!meeting) return null;

  const tenantId = await getTenantId().catch(() => null);
  const [sectionRows, itemRows, sectionMinuteRows, aiJob, approvedFile, finishIn, finalizedRow, googleDoc, laterMeeting] =
    await Promise.all([
      db.query.sections.findMany({
        where: eq(sections.meetingId, meetingId),
        columns: { id: true, isPrivate: true, sortOrder: true },
        with: {
          items: {
            columns: { id: true, isPrivate: true, sortOrder: true },
          },
        },
      }),
      db.query.itemMinutes.findMany({
        where: eq(itemMinutes.meetingId, meetingId),
        columns: {
          agendaItemId: true,
          notes: true,
          motionText: true,
          motionByUserId: true,
          secondedByUserId: true,
          votes: true,
          motionResult: true,
          skipped: true,
          updatedAt: true,
        },
      }),
      db.query.sectionMinutes.findMany({
        where: eq(sectionMinutes.meetingId, meetingId),
        columns: {
          notes: true,
          motionText: true,
          motionByUserId: true,
          secondedByUserId: true,
          votes: true,
          motionResult: true,
          updatedAt: true,
        },
      }),
      db.query.jobs.findFirst({
        where: and(eq(jobs.meetingId, meetingId), eq(jobs.type, "AUTO_MINUTES")),
        orderBy: [desc(jobs.createdAt)],
        columns: { status: true, completedAt: true, createdAt: true, payload: true },
      }),
      db.query.minutesFiles.findFirst({
        where: eq(minutesFiles.meetingId, meetingId),
        orderBy: [desc(minutesFiles.createdAt)],
        columns: { id: true, fileName: true, createdAt: true },
        with: { uploadedByUser: { columns: { name: true, email: true } } },
      }),
      getMinutesFinishIn(tenantId),
      db.query.minutesFinalized.findFirst({
        where: eq(minutesFinalized.meetingId, meetingId),
        columns: { createdAt: true },
      }),
      db.query.minutesGoogleDocs.findFirst({
        where: eq(minutesGoogleDocs.meetingId, meetingId),
        orderBy: [desc(minutesGoogleDocs.createdAt)],
        columns: { createdAt: true },
      }),
      db.query.meetings.findFirst({
        where: gt(meetings.date, meeting.date),
        orderBy: [asc(meetings.date)],
        columns: { date: true },
      }),
    ]);

  // Agenda order, so "the first item still empty" means the first one the
  // secretary would reach rather than whatever the database returned first.
  const orderedSections = [...sectionRows].sort(
    (a, b) => a.sortOrder - b.sortOrder
  );
  // A skipped item is not owed any minutes, so it is neither counted nor
  // offered as the place to resume.
  const skippedIds = new Set(
    itemRows.filter((row) => row.skipped).map((row) => row.agendaItemId)
  );
  const orderedItems = orderedSections.flatMap((section) =>
    [...section.items]
      .filter((item) => !skippedIds.has(item.id))
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((item) => ({
        id: item.id,
        // Editor-visible means neither the item nor its section is private.
        editable: !section.isPrivate && !item.isPrivate,
      }))
  );

  const filled = new Set(
    itemRows.filter(hasMinutesContent).map((row) => row.agendaItemId)
  );

  const withContent = orderedItems.filter((item) => filled.has(item.id)).length;
  const firstEmpty = orderedItems.find((item) => !filled.has(item.id));
  const firstEmptyEditable = orderedItems.find(
    (item) => item.editable && !filled.has(item.id)
  );

  // Latest write across both minutes tables — the pair is one logical record.
  const lastUpdatedAt = [...itemRows, ...sectionMinuteRows]
    .filter(hasMinutesContent)
    .map((row) => row.updatedAt)
    .reduce<Date | null>(
      (latest, stamp) => (!latest || stamp > latest ? stamp : latest),
      null
    );

  const aiState: AiMinutesState = !aiJob
    ? "none"
    : aiJob.status === "COMPLETED"
      ? "ready"
      : aiJob.status === "FAILED" || isAbandonedMinutesJob(aiJob)
        ? "failed"
        : "running";

  return {
    notes: {
      withContent,
      total: orderedItems.length,
      lastUpdatedAt: lastUpdatedAt?.toISOString() ?? null,
      resumeItemId: firstEmpty?.id ?? null,
      resumeEditItemId: firstEmptyEditable?.id ?? null,
    },
    ai: {
      state: aiState,
      generatedAt:
        aiState === "ready" ? (aiJob?.completedAt?.toISOString() ?? null) : null,
    },
    approved: {
      fileId: approvedFile?.id ?? null,
      fileName: approvedFile?.fileName ?? null,
      uploadedAt: approvedFile?.createdAt.toISOString() ?? null,
      uploadedByName:
        approvedFile?.uploadedByUser?.name || approvedFile?.uploadedByUser?.email || null,
    },
    laterMeetingDate: laterMeeting?.date ?? null,
    // What was actually done wins over the district's default: either door
    // is offered, so the setting says only which one is primary.
    finish: (() => {
      const mode = finalizedRow ? "app" : googleDoc ? "google" : finishIn;
      return {
        mode,
        doneAt: (mode === "app" ? finalizedRow?.createdAt : googleDoc?.createdAt)?.toISOString() ?? null,
      };
    })(),
  };
}
