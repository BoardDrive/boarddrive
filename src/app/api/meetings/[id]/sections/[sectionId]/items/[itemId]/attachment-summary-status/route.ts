import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections } from "@/lib/db/schema";
import { eq, asc, and } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { canEditItem } from "@/lib/permissions";

// Attachments uploaded within this window without a summary are treated as still-processing.
// Older nulls (non-extractable files, failed runs, AI disabled) will never get a summary.
const RECENT_UPLOAD_WINDOW_MS = 90_000;

// GET /api/meetings/[id]/sections/[sectionId]/items/[itemId]/attachment-summary-status
// Returns the current AI summary state of every attachment on the item so the client can
// render a live checklist while it waits for in-flight workflows.
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id: meetingId, sectionId, itemId } = await params;

  const meetingResult = await findMeeting(db, meetingId, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    columns: { id: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, createdBy: true },
    with: {
      attachments: {
        columns: { id: true, fileName: true, aiSummary: true, createdAt: true },
        orderBy: [asc(attachments.sortOrder)],
      },
    },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  if (!canEditItem(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const now = Date.now();
  const data = item.attachments.map((a) => {
    const hasSummary = !!a.aiSummary;
    const isPending =
      !hasSummary && !!a.createdAt && now - a.createdAt.getTime() < RECENT_UPLOAD_WINDOW_MS;
    return { id: a.id, fileName: a.fileName, hasSummary, isPending };
  });

  return NextResponse.json({ attachments: data });
}
