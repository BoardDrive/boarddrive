import { NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { desc } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";

// GET /api/meetings/clone-sources (SUPERUSER only)
//
// Returns a compact list of past meetings in the current tenant that can be
// used as the source for cloning into a new meeting. Powers the "Copy from
// past meeting" picker in the create-meeting modal.
export async function GET() {
  const result = await requireRole("SUPERUSER");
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
    .orderBy(desc(meetings.date))
    .limit(50);

  return NextResponse.json({ data: rows });
}
