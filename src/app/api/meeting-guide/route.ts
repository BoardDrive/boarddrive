import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";

import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import {
  itemMinutes,
  jobs,
  meetingFeedback,
  meetings,
  minutesFeedback,
  minutesFiles,
  minutesFinalized,
  minutesGoogleDocs,
  sections,
} from "@/lib/db/schema";
import { hasMinutesContent } from "@/lib/minutes-status";
import type { MeetingGuideSnapshot } from "@/lib/meeting-guide/steps";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/meeting-guide?meetingId=<id>
 *
 * What one meeting says about itself, for the Meeting Guide's check marks
 * (src/lib/meeting-guide/steps.ts). Read-only and derived: no new columns.
 *
 * `meetingId` is the meeting on screen: the guide is drawn only on pages that
 * are working on one.
 *
 * Editors only — the guide walks through building an agenda. It reports
 * whether things exist, never their content, so there is no private-section
 * filtering to do and no capability gate: the Pro steps are shown, badged, on
 * every plan, and their own routes enforce the plan when used.
 */
export async function GET(request: NextRequest) {
  const auth = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in auth) return auth.response;

  const requested = request.nextUrl.searchParams.get("meetingId");
  if (!requested || !UUID_RE.test(requested)) {
    return NextResponse.json({ error: "Invalid meetingId" }, { status: 400 });
  }

  const db = await getTenantDb();

  try {
    const meeting = await db.query.meetings.findFirst({ where: eq(meetings.id, requested) });
    if (!meeting) {
      return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }

    const [sectionRows, minuteRows, feedback, minutesReview, finalized, googleDoc, filed, aiRun] =
      await Promise.all([
      db.query.sections.findMany({
        where: eq(sections.meetingId, meeting.id),
        orderBy: (s, { asc }) => asc(s.sortOrder),
        columns: { id: true },
        with: {
          items: {
            orderBy: (items, { asc }) => asc(items.sortOrder),
            columns: {
              id: true,
              description: true,
              recommendedAction: true,
              status: true,
              itemSummary: true,
            },
            with: { attachments: { columns: { id: true } } },
          },
        },
      }),
      db.query.itemMinutes.findMany({
        where: eq(itemMinutes.meetingId, meeting.id),
        columns: {
          notes: true,
          motionText: true,
          motionByUserId: true,
          secondedByUserId: true,
          votes: true,
          motionResult: true,
        },
      }),
      db.query.meetingFeedback.findFirst({
        where: eq(meetingFeedback.meetingId, meeting.id),
        columns: { id: true },
      }),
      db.query.minutesFeedback.findFirst({
        where: eq(minutesFeedback.meetingId, meeting.id),
        columns: { id: true },
      }),
      db.query.minutesFinalized.findFirst({
        where: eq(minutesFinalized.meetingId, meeting.id),
        columns: { id: true },
      }),
      db.query.minutesGoogleDocs.findFirst({
        where: eq(minutesGoogleDocs.meetingId, meeting.id),
        columns: { id: true },
      }),
      db.query.minutesFiles.findFirst({
        where: eq(minutesFiles.meetingId, meeting.id),
        columns: { id: true },
      }),
      db.query.jobs.findFirst({
        where: and(
          eq(jobs.meetingId, meeting.id),
          eq(jobs.type, "AUTO_MINUTES"),
          eq(jobs.status, "COMPLETED")
        ),
        columns: { id: true },
      }),
    ]);

    const items = sectionRows.flatMap((s) => s.items);
    const data: MeetingGuideSnapshot = {
      meetingId: meeting.id,
      meetingDate: meeting.date,
      firstItemId: items[0]?.id ?? null,
      itemCount: items.length,
      itemWithDetails: items.some(
        (i) => i.description.trim() !== "" || i.recommendedAction.trim() !== ""
      ),
      attachmentCount: items.reduce((n, i) => n + i.attachments.length, 0),
      itemReady: items.some((i) => i.status === "READY_TO_PUBLISH"),
      qualityReviewed: !!feedback,
      published: meeting.status === "PUBLISHED" || meeting.publishedAt !== null,
      summaries: items.some((i) => !!i.itemSummary?.trim()),
      podcast: !!meeting.podcastScript || !!meeting.podcastAudioDriveId,
      minutesCaptured: minuteRows.some((r) => hasMinutesContent(r)),
      aiMinutes: !!aiRun,
      minutesQualityReviewed: !!minutesReview,
      minutesFinalized: !!finalized || !!googleDoc,
      minutesFiled: !!filed,
    };
    return NextResponse.json({ data });
  } catch (err) {
    console.error("[/api/meeting-guide] failed:", err);
    return NextResponse.json({ error: "Failed to load the meeting guide" }, { status: 500 });
  }
}
