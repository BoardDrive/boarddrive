import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, sections } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { applyTemplateToMeeting } from "@/lib/meeting-template-apply";

// POST /api/meetings/[id]/apply-template
//
// Pre-populates a freshly-created meeting from a template. Body may include
// `templateId` to pick a specific template; otherwise the template is
// resolved by the meeting's type.
//
// Pulled out into its own endpoint (rather than fanning out N+M section/item
// inserts from the client) so creation is a single round-trip and runs
// inside the tenant boundary check exactly once.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER", "PLATFORM_ADMIN");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
  });
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Refuse to overwrite a meeting that already has any sections.
  const existingSections = await db.query.sections.findMany({
    where: eq(sections.meetingId, id),
    columns: { id: true },
    limit: 1,
  });
  if (existingSections.length > 0) {
    return NextResponse.json(
      { error: "Meeting already has sections — apply-template is only for fresh meetings" },
      { status: 409 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const templateId: string | undefined = body?.templateId;

  const applied = await applyTemplateToMeeting(db, {
    meetingId: id,
    meetingType: meeting.type,
    templateId,
    createdBy: result.user.id,
  });

  return NextResponse.json({ data: applied });
}
