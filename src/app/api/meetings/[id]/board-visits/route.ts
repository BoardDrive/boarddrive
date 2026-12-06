import { NextResponse } from "next/server";

import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { loadBoardVisits } from "@/lib/board-visits-query";

/**
 * GET /api/meetings/[id]/board-visits
 *
 * Which board members have been into the app since this agenda was published,
 * for the Tools menu. Read-only, derived from sign-in history and last-seen
 * activity that the app already records — it does not track reading.
 *
 * SUPERUSER-only, and deliberately not offered more widely: this is a list of
 * named officials with the ones who have not been in collected at the bottom,
 * which is a different thing to hand around than a meeting download.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;

  const db = await getTenantDb();
  const { id } = await params;

  try {
    const visits = await loadBoardVisits(db, id);
    if (!visits) {
      return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }
    return NextResponse.json({ visits });
  } catch (err) {
    console.error("[/api/meetings/[id]/board-visits] failed:", err);
    return NextResponse.json(
      { error: "Could not load board visits" },
      { status: 500 }
    );
  }
}
