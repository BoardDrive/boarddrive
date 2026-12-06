import { NextResponse } from "next/server";

import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { loadMinutesStatus } from "@/lib/minutes-status-query";

/**
 * GET /api/meetings/[id]/minutes-status
 *
 * Where this meeting's minutes stand, for the Tools menu. Read-only and
 * derived — no new columns, no writes. Superuser-only because every row it
 * annotates (Minutes Mode, the Minutes Editor, the approved-minutes upload) is
 * superuser-only; the two rows admins can also see (Word template, motion
 * sheet) are downloads with no state to report.
 *
 * Deliberately not gated on a single `requireFeature` call: it summarises four
 * capabilities at once, and a district that has turned one of them off should
 * still get the status of the others rather than a 403 for the whole menu.
 * Every underlying surface enforces its own gate on the way in.
 *
 * No plan gate either. It used to 403 below Pro, while writing minutes by hand
 * was available on every plan: the district could write minutes but not read
 * where they stood.
 *
 * The edit page also embeds this payload in /edit-data so the menu is seeded
 * before first open; this route remains for silent refresh when Tools opens.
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
    const status = await loadMinutesStatus(db, id);
    if (!status) {
      return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[/api/meetings/[id]/minutes-status] failed:", err);
    return NextResponse.json(
      { error: "Could not load minutes status" },
      { status: 500 }
    );
  }
}
