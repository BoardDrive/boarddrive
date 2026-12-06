import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { sections, agendaItems, attachments } from "@/lib/db/schema";
import { getTenantId } from "@/lib/tenant";
import { removeAttachmentFiles } from "@/lib/attachments/remove-files";
import { eq, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireUnfrozenFields, requireUnfrozenStructure } from "@/lib/publish-freeze";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { renamedTitle } from "@/lib/agenda-titles";
import { renumberMeetingSections } from "@/lib/db/agenda-renumber";

// PUT /api/meetings/[id]/sections/[sectionId] (ADMIN only)
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId } = await params;

  // Verify meeting belongs to tenant
  const meetingResult = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;
  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;

  // Loaded for the publish-freeze guard, so a client that re-sends an unchanged
  // title/sortOrder/isPrivate alongside a description edit isn't refused.
  const existing = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, title: true, sortOrder: true, isPrivate: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const frozen = requireUnfrozenFields(meeting.status, "section", body, existing);
  if (frozen) return frozen;
  const { title, sortOrder, isPrivate, description, motion, motionIsReady, motionSortOrder, descriptionIsPrivate, descriptionIsReady } = body;

  // The number is never taken from the caller — only the name half of an
  // incoming title survives here, and the renumber pass below re-derives the
  // real "1. "/"2. " prefix from the section's actual position. Position
  // itself is decided exclusively by the bulk reorder route, not this route —
  // no caller sends sortOrder here today, and accepting one would let a
  // single-section write silently desync from the rest of the agenda.
  const updates: Record<string, unknown> = { updatedAt: new Date() };
  // Only a real rename is written (and renumbered); the editor resends the
  // unchanged title alongside description and motion edits.
  const newTitle = renamedTitle(title, existing.title);
  if (newTitle !== undefined) updates.title = newTitle;
  if (description !== undefined) updates.description = sanitizeRichTextForStorage(description);
  if (motion !== undefined) updates.motion = sanitizeRichTextForStorage(motion);
  if (motionIsReady !== undefined) updates.motionIsReady = motionIsReady;
  if (motionSortOrder !== undefined) updates.motionSortOrder = motionSortOrder;
  if (descriptionIsPrivate !== undefined) updates.descriptionIsPrivate = descriptionIsPrivate;
  if (descriptionIsReady !== undefined) updates.descriptionIsReady = descriptionIsReady;
  if (isPrivate !== undefined) updates.isPrivate = isPrivate;
  void sortOrder;

  const whereSection = and(eq(sections.id, sectionId), eq(sections.meetingId, id));
  const finalSection = newTitle === undefined
    ? (await db.update(sections).set(updates).where(whereSection).returning())[0]
    : await db.transaction(async (tx) => {
        const [updated] = await tx.update(sections).set(updates).where(whereSection).returning();
        if (!updated) return updated;
        const rows = await renumberMeetingSections(tx, id);
        const row = rows.find((r) => r.id === sectionId);
        return row ? { ...updated, sortOrder: row.sortOrder, title: row.title } : updated;
      });

  if (!finalSection) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  return NextResponse.json({ data: finalSection });
}

// DELETE /api/meetings/[id]/sections/[sectionId] (ADMIN only)
export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string; sectionId: string }> }
) {
  const result = await requireRole("SUPERUSER");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true, status: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;
  const meetingCheck = meetingCheckResult.meeting;

  const frozen = requireUnfrozenStructure(meetingCheck.status);
  if (frozen) return frozen;

  const { deleted, removedFiles } = await db.transaction(async (tx) => {
    // Every attachment under the section's items goes with it by cascade;
    // read them first so their files can be removed once this commits.
    const removedFiles = await tx
      .select({
        id: attachments.id,
        driveFileId: attachments.driveFileId,
        storageKey: attachments.storageKey,
        storageProvider: attachments.storageProvider,
      })
      .from(attachments)
      .innerJoin(agendaItems, eq(attachments.agendaItemId, agendaItems.id))
      .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
      .where(and(eq(sections.id, sectionId), eq(sections.meetingId, id)));
    const [row] = await tx
      .delete(sections)
      .where(and(eq(sections.id, sectionId), eq(sections.meetingId, id)))
      .returning();
    // Close the gap the deletion left in the numbering.
    if (row) await renumberMeetingSections(tx, id);
    return { deleted: row, removedFiles };
  });

  if (!deleted) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // Non-fatal and scope-checked — see removeAttachmentFiles.
  await removeAttachmentFiles(removedFiles, await getTenantId(), `[/api/meetings/${id}/sections/${sectionId} DELETE]`);

  return NextResponse.json({ data: deleted });
}
