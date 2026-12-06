import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections } from "@/lib/db/schema";
import { requireAuth } from "@/lib/api-auth";
import { canEditItem } from "@/lib/permissions";
import { featureEnabled } from "@/lib/features-server";

// GET /api/meetings/.../attachments/[attachmentId]/privacy-check
//
// One attachment's privacy-check result (beta `attachmentPrivacyCheckEnabled`),
// for the Review Attachment dialog right after an upload. The check runs after
// the upload responds, so the dialog asks while the row still says "pending"
// and asks again until it doesn't. Same access as editing the attachment.
//
// `featureEnabled`, not `requireFeature`: the dialog asks for every district,
// and "off" is an answer here, not a refusal.
export async function GET(
  _request: Request,
  {
    params,
  }: { params: Promise<{ id: string; sectionId: string; itemId: string; attachmentId: string }> }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  if (!(await featureEnabled("attachmentPrivacyCheckEnabled"))) {
    return NextResponse.json({ data: { enabled: false, level: null, reasons: [] } });
  }

  const db = await getTenantDb();
  const { id, sectionId, itemId, attachmentId } = await params;

  const meetingResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingResult) return meetingResult.response;
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true },
  });
  if (!section) return NextResponse.json({ error: "Section not found" }, { status: 404 });
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { createdBy: true },
  });
  if (!item || !canEditItem(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }
  const row = await db.query.attachments.findFirst({
    where: and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)),
    columns: { privacyLevel: true, privacyReasons: true },
  });
  if (!row) return NextResponse.json({ error: "Attachment not found" }, { status: 404 });

  return NextResponse.json({
    data: { enabled: true, level: row.privacyLevel, reasons: row.privacyReasons ?? [] },
  });
}
