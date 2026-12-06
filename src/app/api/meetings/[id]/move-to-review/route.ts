import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { getTenantPlan } from "@/lib/tenant";
import { freeReleaseDenial } from "@/lib/plan-limits";

// POST /api/meetings/[id]/move-to-review (SUPERUSER only)
//
// Move a meeting to review status from either DRAFT or PUBLISHED. DRAFT→REVIEW
// gives board presidents a preview window; PUBLISHED→REVIEW pulls the meeting
// off the public schedule for late edits without dropping it all the way to
// DRAFT.
export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id } = await params;

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
    columns: {
      id: true,
      status: true,
    },
  });

  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  if (meeting.status !== "DRAFT" && meeting.status !== "PUBLISHED") {
    return NextResponse.json(
      { error: "Only draft or published meetings can be moved to review" },
      { status: 400 }
    );
  }

  // FREE's one release, spent by leaving DRAFT — review counts, or a district
  // could put one meeting in front of the board and publish another. A
  // PUBLISHED meeting stepping back to REVIEW spends nothing.
  if (meeting.status === "DRAFT") {
    const denial = await freeReleaseDenial(db, await getTenantPlan(), meeting.id);
    if (denial) return denial;
  }

  const [updated] = await db
    .update(meetings)
    // Clearing publishedAt for the same reason POST /unpublish does: this pulls
    // the agenda off the public schedule, so "since published" has to restart
    // when it becomes visible again. Without it the board-visit window still
    // counted from the FIRST posting, so visits recorded while the meeting sat
    // in review — when nothing was public — were reported as visits to a
    // published agenda, and the re-publish did not reset the clock.
    //
    // Unconditional rather than branched on the old status: a DRAFT meeting
    // reaching here already has a null publishedAt, because unpublish is the
    // only way back to DRAFT and it clears the column too.
    .set({ status: "REVIEW", publishedAt: null, updatedAt: new Date() })
    .where(eq(meetings.id, id))
    .returning();

  return NextResponse.json({ data: updated });
}
