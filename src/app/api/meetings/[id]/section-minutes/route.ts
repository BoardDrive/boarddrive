import { findMeeting } from "@/lib/api-helpers";
import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sectionMinutes } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";

// GET /api/meetings/[id]/section-minutes — returns all section-minutes rows for the meeting
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;

  const db = await getTenantDb();

  const { id } = await params;
  const meetingResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  const rows = await db.query.sectionMinutes.findMany({
    where: eq(sectionMinutes.meetingId, id),
  });

  return NextResponse.json({ data: rows });
}
