/**
 * GET /api/meetings/[id]/transcript-pdf?transcriptId=
 *
 * The verbatim transcript an AI Minute Maker run read, as a PDF of
 * timestamped lines (src/ee/pdf/minutes-maker-pdf.tsx). SUPERUSER only, for
 * the reason /transcript gives: it is everything the room said, closed
 * session included. Times carry the run's saved video timing fix, so they
 * match the player.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { findMeeting } from "@/lib/api-helpers";
import { meetingTranscripts, settings } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { groupTranscriptLines } from "@/lib/minutes-source-window";
import { buildTranscriptPdf, transcriptSegmentsFromRow } from "@/ee";

const TAG = "[/api/meetings/[id]/transcript-pdf]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
  if (gate) return gate;

  const transcriptId = request.nextUrl.searchParams.get("transcriptId");
  if (!UUID_RE.test(id) || !transcriptId || !UUID_RE.test(transcriptId)) {
    return NextResponse.json({ error: "Send a meeting id and a transcriptId" }, { status: 400 });
  }
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  const db = await getTenantDb();

  const meetingResult = await findMeeting(db, id, { id: true, title: true, type: true, date: true, time: true, location: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const [[row], districtSetting, logoBytes] = await Promise.all([
    db
      .select({
        segments: meetingTranscripts.segments,
        createdAt: meetingTranscripts.createdAt,
        videoOffsetMs: meetingTranscripts.videoOffsetMs,
      })
      .from(meetingTranscripts)
      .where(and(eq(meetingTranscripts.id, transcriptId), eq(meetingTranscripts.meetingId, id))),
    db.query.settings.findFirst({ where: eq(settings.key, "districtName") }),
    loadMeetingLogo(tenantId),
  ]);
  if (!row) return NextResponse.json({ error: "Transcript not found" }, { status: 404 });

  try {
    const buffer = await buildTranscriptPdf({
      meeting: {
        title: meeting.title,
        type: meeting.type,
        date: meeting.date,
        time: meeting.time,
        location: meeting.location,
        districtName: districtSetting?.value || "School District",
      },
      logoBytes,
      createdAt: row.createdAt,
      lines: groupTranscriptLines(transcriptSegmentsFromRow(row.segments)),
      offsetMs: row.videoOffsetMs ?? 0,
    });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${meeting.date}-Transcript.pdf"`,
        // Verbatim, closed session included: never a shared cache.
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error(`${TAG} render failed for transcript ${transcriptId}:`, err);
    return NextResponse.json({ error: "The PDF could not be made" }, { status: 500 });
  }
}
