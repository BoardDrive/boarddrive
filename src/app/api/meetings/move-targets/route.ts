import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { desc, inArray } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";

// GET /api/meetings/move-targets
//
// Returns DRAFT and REVIEW meetings in the current tenant. Powers the meeting
// dropdown in the agenda item Move modal so editors can move an item into a
// different in-progress meeting. PUBLISHED and ARCHIVED meetings are excluded
// because their agendas are frozen.
export async function GET() {
  const result = await requireRole("SUPERUSER", "ADMIN", "STAFF");
  if ("response" in result) return result.response;

  const db = await getTenantDb();

  const rows = await db
    .select({
      id: meetings.id,
      title: meetings.title,
      type: meetings.type,
      date: meetings.date,
      status: meetings.status,
    })
    .from(meetings)
    .where(inArray(meetings.status, ["DRAFT", "REVIEW"]))
    .orderBy(desc(meetings.date))
    .limit(50);

  return NextResponse.json({ data: rows });
}
