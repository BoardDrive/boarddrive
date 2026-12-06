/**
 * GET /api/meetings/[id]/ai-minutes-pdf
 *
 * The latest completed AI Minute Maker run as a PDF: every entry at its
 * fullest version, in agenda order (src/ee/pdf/minutes-maker-pdf.tsx). The
 * same run, roles and capability as /ai-notes, which the shelf shows it from.
 */
import { NextResponse } from "next/server";
import { and, asc, desc, eq } from "drizzle-orm";
import { findMeeting } from "@/lib/api-helpers";
import { agendaItems, jobs, sections, settings } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { loadMeetingLogo } from "@/lib/pdf/logo";
import { aiMinutesSections, buildAiMinutesPdf, minutesOutputFromJobResult, type AiMinutesEntry } from "@/ee";

const TAG = "[/api/meetings/[id]/ai-minutes-pdf]";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
  if (gate) return gate;
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  const db = await getTenantDb();

  const meetingResult = await findMeeting(db, id, { id: true, title: true, type: true, date: true, time: true, location: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const [job, agenda, districtSetting, logoBytes] = await Promise.all([
    db.query.jobs.findFirst({
      where: and(eq(jobs.meetingId, id), eq(jobs.type, "AUTO_MINUTES"), eq(jobs.status, "COMPLETED")),
      orderBy: [desc(jobs.completedAt)],
      columns: { result: true, completedAt: true },
    }),
    db.query.sections.findMany({
      where: eq(sections.meetingId, id),
      orderBy: [asc(sections.sortOrder)],
      columns: { id: true, title: true },
      with: { items: { columns: { id: true, title: true }, orderBy: [asc(agendaItems.sortOrder)] } },
    }),
    db.query.settings.findFirst({ where: eq(settings.key, "districtName") }),
    loadMeetingLogo(tenantId),
  ]);

  const record = job?.result ? minutesOutputFromJobResult(job.result) : null;
  if (!job || !record) {
    return NextResponse.json({ error: "No AI Minutes have been generated for this meeting yet" }, { status: 404 });
  }

  try {
    const buffer = await buildAiMinutesPdf({
      meeting: {
        title: meeting.title,
        type: meeting.type,
        date: meeting.date,
        time: meeting.time,
        location: meeting.location,
        districtName: districtSetting?.value || "School District",
      },
      logoBytes,
      generatedAt: job.completedAt ?? new Date(),
      model: record.model,
      sections: aiMinutesSections(record.minutesOutput.agendaItems as AiMinutesEntry[], { sections: agenda }),
    });
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${meeting.date}-AI-Minutes.pdf"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    console.error(`${TAG} render failed for meeting ${id}:`, err);
    return NextResponse.json({ error: "The PDF could not be made" }, { status: 500 });
  }
}
