import { NextResponse } from "next/server";

import { requireRole } from "@/lib/api-auth";
import { getTenantDb } from "@/lib/db/tenant-db";
import { loadAiToolsStatus } from "@/lib/ai-tools-status-query";

/**
 * GET /api/meetings/[id]/ai-status
 *
 * Where each AI tool stands, for the Tools menu's AI column: the quality
 * review's last run, how much of the agenda carries a summary, and the
 * podcast's three steps. Read-only and derived from rows the tools already
 * write. One route rather than three so opening the menu costs one round trip.
 *
 * SUPERUSER-only to match the menu that renders it.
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
    const status = await loadAiToolsStatus(db, id);
    if (!status) {
      return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
    }
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[/api/meetings/[id]/ai-status] failed:", err);
    return NextResponse.json(
      { error: "Could not load AI tool status" },
      { status: 500 }
    );
  }
}
