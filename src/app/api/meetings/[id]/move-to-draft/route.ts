import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";

// POST /api/meetings/[id]/move-to-draft (SUPERUSER only)
//
// Demote a review meeting back to draft. Board presidents will no longer see
// it in their dashboard. No Drive rename is needed — DRAFT and REVIEW share
// the same "Draft - " folder prefix.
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

  if (meeting.status !== "REVIEW") {
    return NextResponse.json(
      { error: "Only review meetings can be moved back to draft" },
      { status: 400 }
    );
  }

  const [updated] = await db
    .update(meetings)
    .set({ status: "DRAFT", updatedAt: new Date() })
    .where(eq(meetings.id, id))
    .returning();

  return NextResponse.json({ data: updated });
}
