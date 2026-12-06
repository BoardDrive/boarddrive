import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { start } from "workflow/api";
import { meetingSummaryWorkflow } from "@/ee";

// POST /api/meetings/[id]/regenerate-summaries (SUPERUSER/ADMIN, Pro)
//
// Kicks off the meetingSummaryWorkflow in the background, which builds a
// summary PDF from stored per-item AI summaries and uploads it to Drive.
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // ADMIN too: Summary Maker is open to admins and rebuilds this PDF by itself
  // whenever a generation finishes, so the rebuild has to be theirs to start.
  // It reads summaries that already exist and calls no model.
  const result = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in result) return result.response;
  const gate = await requireFeature("aiItemSummaryEnabled");
  if (gate) return gate;

  // No AI quota charge: meetingSummaryWorkflow makes no model call. It reads
  // the aiSummary rows that are already stored and renders them to a PDF, so
  // charging the district's daily allowance spent a request on an action with
  // no inference behind it — and a district near its cap lost the ability to
  // re-render a PDF it had already paid to generate.
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "No tenant context" }, { status: 400 });
  }
  await start(meetingSummaryWorkflow, [{ meetingId: id, tenantId }]);
  console.log(`[regenerate-summaries] Meeting summary workflow started for ${id}`);

  return NextResponse.json({ started: true });
}
