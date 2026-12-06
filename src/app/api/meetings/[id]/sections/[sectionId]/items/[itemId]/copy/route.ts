import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, sections } from "@/lib/db/schema";
import { eq, asc, and } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { canCreateItem } from "@/lib/permissions";
import { splitTitle } from "@/lib/agenda-titles";
import { renumberSectionItems, SORT_ORDER_APPEND } from "@/lib/db/agenda-renumber";
import { isNoticeFrozen } from "@/lib/notice-freeze";
import { HTML_PASTE_MIME } from "@/lib/types";
import { getTenantId } from "@/lib/tenant";
import { credentialForTenant, PLATFORM_DRIVE } from "@/lib/google/drive-credential";
import { resolveMeetingDraftFolder } from "@/lib/google/drive";
import { fileRef } from "@/lib/storage/file-ref";
import { copyStoredFile } from "@/lib/storage/files";
import { incomingAttachmentPath } from "@/lib/storage/paths";

// POST /api/meetings/[id]/sections/[sectionId]/items/[itemId]/copy
//
// Duplicates a published item — content, summary, and attachments — into a
// section of a different, still-editable (DRAFT/REVIEW) meeting. The
// original item is left untouched; this is a create, not a move. Admins and
// Superusers only, and only once the source meeting has been published —
// before that, "Move" already covers repositioning an item.
export async function POST(
  request: NextRequest,
  {
    params,
  }: { params: Promise<{ id: string; sectionId: string; itemId: string }> }
) {
  const result = await requireRole("SUPERUSER", "ADMIN");
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id: meetingId, sectionId, itemId } = await params;

  const meetingResult = await findMeeting(db, meetingId, { id: true, status: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  // Copy exists for the frozen side of the lifecycle — while a meeting is
  // still DRAFT/REVIEW, Move already covers repositioning an item, including
  // to another in-progress meeting.
  if (!isNoticeFrozen(meeting.status)) {
    return NextResponse.json(
      { error: "Only items on a published meeting can be copied" },
      { status: 400 }
    );
  }

  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, meetingId)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  const sourceItem = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    with: {
      attachments: { orderBy: [asc(attachments.sortOrder)] },
    },
  });
  if (!sourceItem) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { targetSectionId } = body;
  if (typeof targetSectionId !== "string" || targetSectionId.length === 0) {
    return NextResponse.json({ error: "targetSectionId is required" }, { status: 400 });
  }

  const targetSection = await db.query.sections.findFirst({
    where: eq(sections.id, targetSectionId),
    with: {
      meeting: true,
    },
  });
  if (!targetSection) {
    return NextResponse.json({ error: "Target section not found" }, { status: 404 });
  }
  // Destination meeting must still be editable — a copy is a new item, and
  // new items can't be created on a published/archived agenda.
  if (targetSection.meeting.status !== "DRAFT" && targetSection.meeting.status !== "REVIEW") {
    return NextResponse.json(
      { error: "Target meeting must be DRAFT or REVIEW" },
      { status: 400 }
    );
  }
  if (!canCreateItem(result.user, targetSection.isPrivate)) {
    return NextResponse.json({ error: "Cannot copy item into this section" }, { status: 403 });
  }

  // Cascade privacy into a private destination section, same as Move — but
  // otherwise carry the source item's own privacy flag forward as-is.
  const isPrivate = targetSection.isPrivate ? true : sourceItem.isPrivate;

  // Letter and position both come from the renumber pass, not from counting
  // `targetSection.items` by hand — that count was a snapshot from the read
  // above and can be stale by the time this write lands.
  const newItem = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(agendaItems)
      .values({
        sectionId: targetSectionId,
        title: splitTitle(sourceItem.title).name,
        description: sourceItem.description,
        recommendedAction: sourceItem.recommendedAction,
        recommendedActionType: sourceItem.recommendedActionType,
        sortOrder: SORT_ORDER_APPEND,
        // The copy is new preparation work in the destination meeting, so it
        // starts Draft regardless of the source item's status — matching how
        // every other item creation path in the app behaves.
        status: "DRAFT",
        isPrivate,
        createdBy: result.user.id,
        aiSummary: sourceItem.aiSummary,
        aiSummaryAt: sourceItem.aiSummaryAt,
      })
      .returning();

    const rows = await renumberSectionItems(tx, targetSectionId);
    const row = rows.find((r) => r.id === inserted.id);
    return row ? { ...inserted, sortOrder: row.sortOrder, title: row.title } : inserted;
  });

  const attachmentErrors: string[] = [];
  if (sourceItem.attachments.length > 0) {
    const tenantId = await getTenantId();
    const cred = tenantId ? await credentialForTenant(tenantId) : PLATFORM_DRIVE;
    // Resolved lazily — only meetings with at least one Drive-backed
    // attachment to copy ever need the destination folder.
    let parentFolderId: string | null = null;

    for (let i = 0; i < sourceItem.attachments.length; i++) {
      const src = sourceItem.attachments[i];
      const attachmentIsPrivate = targetSection.isPrivate ? true : src.isPrivate;

      const ref = fileRef(src);
      if (ref?.kind === "drive" || ref?.kind === "hosted") {
        try {
          if (!tenantId) {
            throw new Error("Tenant context is required to copy stored files");
          }
          if (ref.kind === "drive" && !parentFolderId) {
            parentFolderId = await resolveMeetingDraftFolder(cred, targetSection.meeting);
          }
          const destKey =
            ref.kind === "hosted"
              ? incomingAttachmentPath({
                  tenantId,
                  meetingId: targetSection.meeting.id,
                  sectionId: targetSection.id,
                  itemId: newItem.id,
                  uploadId: crypto.randomUUID(),
                  fileName: src.fileName,
                })
              : undefined;
          const copied = await copyStoredFile(ref, tenantId, {
            fileName: src.fileName,
            parentFolderId: parentFolderId ?? undefined,
            hostedKey: destKey,
          });
          await db.insert(attachments).values({
            agendaItemId: newItem.id,
            fileName: src.fileName,
            description: src.description,
            driveFileId: copied.kind === "existing" ? copied.driveFileId : null,
            storageKey: copied.kind === "hosted" ? copied.key : null,
            storageProvider: copied.kind === "hosted" ? copied.provider : null,
            mimeType: src.mimeType,
            fileSize: src.fileSize,
            sortOrder: i,
            isPrivate: attachmentIsPrivate,
            aiConsent: src.aiConsent,
            url: null,
            htmlContent: null,
            aiSummary: src.aiSummary,
            aiSummaryAt: src.aiSummaryAt,
          });
        } catch (err) {
          console.error(`[/api/.../copy] Failed to copy stored file for attachment ${src.id}:`, err);
          attachmentErrors.push(src.fileName);
        }
        continue;
      }

      // Link and HTML-paste attachments have no external file to duplicate —
      // just re-insert the row against the new item.
      await db.insert(attachments).values({
        agendaItemId: newItem.id,
        fileName: src.fileName,
        description: src.description,
        driveFileId: null,
        mimeType: src.mimeType,
        fileSize: src.fileSize,
        sortOrder: i,
        isPrivate: src.mimeType === HTML_PASTE_MIME ? true : attachmentIsPrivate,
        aiConsent: src.aiConsent,
        url: src.url,
        htmlContent: src.htmlContent,
        aiSummary: src.aiSummary,
        aiSummaryAt: src.aiSummaryAt,
      });
    }
  }

  const copiedAttachments = await db.query.attachments.findMany({
    where: eq(attachments.agendaItemId, newItem.id),
    orderBy: [asc(attachments.sortOrder)],
  });

  return NextResponse.json(
    {
      data: {
        item: { ...newItem, attachments: copiedAttachments },
        meetingId: targetSection.meeting.id,
        meetingTitle: targetSection.meeting.title,
        meetingDate: targetSection.meeting.date,
        attachmentErrors,
      },
    },
    { status: 201 }
  );
}
