import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { featureEnabled, requireFeature } from "@/lib/features-server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { loadBoardPrepStatus, startBoardPrep } from "@/lib/board-prep";

// POST /api/meetings/[id]/prepare-summaries (SUPERUSER)
//
// Notify Board's "Generate missing summaries": the same fill publishing runs —
// attachment summaries, then item summaries, then the Board Summary archive —
// without the podcast and without sharing anything. Sharing is the send's job:
// whatever the email links or attaches is shared at that moment, so a run
// started to check the summaries first never puts them in front of the board
// on its own.
//
// Only fills gaps, like publishing: an item someone summarized or edited by
// hand is left alone. Summary Maker is the tool for regenerating one. No AI
// quota is charged here; the run charges per model call, and stops at the cap.
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const gate = await requireFeature("aiItemSummaryEnabled");
  if (gate) return gate;
  const db = await getTenantDb();

  const { id } = await params;
  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: { id: true },
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  const status = await loadBoardPrepStatus(db, id);
  if (status?.summaries.running) {
    return NextResponse.json({ error: "Summaries are already being generated" }, { status: 409 });
  }

  const tenantId = await getTenantId();
  if (!tenantId) return NextResponse.json({ error: "No tenant context" }, { status: 400 });

  try {
    const jobId = await startBoardPrep(db, {
      meetingId: id,
      tenantId,
      actorUserId: result.user.id,
      actorLabel: result.user.email ?? result.user.name ?? result.user.id,
      attachmentSummaries: await featureEnabled("aiAttachmentSummaryEnabled"),
      itemSummaries: true,
      podcast: false,
      shareWithBoard: false,
    });
    return NextResponse.json({ jobId }, { status: 202 });
  } catch (err) {
    console.error("[/api/meetings/prepare-summaries] failed to start:", err);
    return NextResponse.json(
      { error: "Could not start generating summaries. Please try again." },
      { status: 502 }
    );
  }
}
