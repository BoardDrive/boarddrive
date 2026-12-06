import { findMeeting } from "@/lib/api-helpers";
import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetingFeedback, settings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { AI_REVIEW_ROLES } from "@/lib/permissions";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import {
  renderQualityReviewPdf,
  type FeedbackFinding,
} from "@/lib/pdf/quality-review-pdf";
import { loadMeetingLogo } from "@/lib/pdf/logo";

// GET /api/meetings/[id]/feedback-pdf
// Same auth gate as the feedback API: SUPERUSER/PLATFORM_ADMIN + Pro
// plan + tenant-level aiMeetingFeedbackEnabled. Streams a one-pager PDF
// containing the summary + all findings grouped by severity.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole(...AI_REVIEW_ROLES);
  if ("response" in auth) return auth.response;

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  const gate = await requireFeature("aiMeetingFeedbackEnabled", { meetingId: (await params).id });
  if (gate) return gate;

  const { id } = await params;
  const db = await getTenantDb(tenantId);

  const meetingResult = await findMeeting(db, id, { id: true, title: true, type: true, date: true, time: true, location: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  // Header matches the agenda PDF's: same district-name read, same logo.
  const [row, districtSetting, logoBytes] = await Promise.all([
    db.query.meetingFeedback.findFirst({
      where: eq(meetingFeedback.meetingId, id),
    }),
    db.query.settings.findFirst({ where: eq(settings.key, "districtName") }),
    loadMeetingLogo(tenantId),
  ]);
  if (!row) {
    return NextResponse.json(
      { error: "No quality review has been generated for this meeting yet." },
      { status: 404 }
    );
  }

  const content = row.content as { summary: string; findings: FeedbackFinding[] };

  const buffer = await renderQualityReviewPdf({
    meeting: {
      title: meeting.title,
      type: meeting.type,
      date: meeting.date,
      time: meeting.time,
      location: meeting.location,
      districtName: districtSetting?.value || "School District",
    },
    logoBytes,
    generatedAt: row.generatedAt.toISOString(),
    model: row.model,
    summary: content.summary ?? "",
    findings: content.findings ?? [],
  });

  const fileName = `${meeting.date}-Quality-Review.pdf`;

  return new NextResponse(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    },
  });
}
