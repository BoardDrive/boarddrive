import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments, agendaItems, sections } from "@/lib/db/schema";
import { eq, and } from "drizzle-orm";
import { requireAuth } from "@/lib/api-auth";
import { canEditItem } from "@/lib/permissions";
import { getTenantId } from "@/lib/tenant";
import { removeAttachmentFiles } from "@/lib/attachments/remove-files";
import { HTML_PASTE_MIME } from "@/lib/types";
import { normalizeLinkInput, parseHttpUrl } from "@/lib/attachments/url";
import { immutableAttachmentWriteError } from "@/lib/storage/immutable-fields";

// PUT /api/meetings/.../attachments/[attachmentId]
export async function PUT(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      sectionId: string;
      itemId: string;
      attachmentId: string;
    }>;
  }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId, itemId, attachmentId } = await params;

  // Verify meeting belongs to tenant
  const meetingResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingResult) return meetingResult.response;

  // Verify the section belongs to this tenant-validated meeting
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // Check item ownership — verify item belongs to correct section
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
  });
  if (!item || !canEditItem(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  // Look up the existing row so we can apply HTML-paste-specific rules (no
  // content edits, no flipping privacy off).
  const existing = await db.query.attachments.findFirst({
    where: and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)),
    columns: { mimeType: true },
  });
  if (!existing) {
    return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
  }
  const isHtmlPaste = existing.mimeType === HTML_PASTE_MIME;

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const { fileName, description, driveFileId, storageKey, storageProvider, mimeType, fileSize, sortOrder, isPrivate, url, aiSummary } =
    body;

  const updates: Record<string, unknown> = { updatedAt: new Date() };
  if (fileName !== undefined) updates.fileName = fileName;
  if (description !== undefined) updates.description = description;
  if (sortOrder !== undefined) updates.sortOrder = sortOrder;

  // The summary is editable: a model wrote the first draft, but it is the
  // district's text once it reaches the board packet, and a wrong sentence
  // needed a human fix rather than another roll of the dice.
  //
  // `aiSummaryAt` is deliberately NOT touched here — it records when the model
  // last wrote, and moving it on a hand edit would misattribute that edit to
  // the model in a field the disclosure trail reads as provenance.
  if (aiSummary !== undefined) {
    if (aiSummary !== null && typeof aiSummary !== "string") {
      return NextResponse.json(
        { error: "aiSummary must be a string or null" },
        { status: 400 }
      );
    }
    const trimmed = typeof aiSummary === "string" ? aiSummary.trim() : null;
    updates.aiSummary = trimmed || null;
  }

  // Which Drive file an attachment points at, and how it is typed, are set
  // once by the ingestion route that verified the bytes — they are not
  // editable metadata. Two reasons this route refuses them outright:
  //
  //   driveFileId — the platform service account can see every district's
  //   Shared Drive, so accepting an id here would let a caller re-point an
  //   attachment at another district's file and then stream it through
  //   /api/attachments/[id]/file or trash it on DELETE.
  //
  //   mimeType — the file route decides from it whether a response is an
  //   "active document" needing `Content-Security-Policy: sandbox` and a
  //   forced download. Relabelling an uploaded SVG as, say, text/plain would
  //   strip that protection and turn it back into a stored-XSS sink.
  //
  // fileSize rides along: it only ever describes the bytes ingested.
  const immutableError = immutableAttachmentWriteError({
    driveFileId,
    storageKey,
    storageProvider,
    mimeType,
    fileSize,
  });
  if (immutableError) {
    return NextResponse.json({ error: immutableError }, { status: 400 });
  }

  // Type the body before any of it reaches Postgres. Unchecked, a non-boolean
  // isPrivate or a non-numeric sortOrder reached the column and came back as a
  // 500 with a driver error, where the caller should have been told what was
  // wrong with their request.
  if (isPrivate !== undefined && typeof isPrivate !== "boolean") {
    return NextResponse.json({ error: "isPrivate must be a boolean" }, { status: 400 });
  }
  if (
    sortOrder !== undefined &&
    (typeof sortOrder !== "number" || !Number.isFinite(sortOrder) || sortOrder < 0)
  ) {
    return NextResponse.json(
      { error: "sortOrder must be a non-negative number" },
      { status: 400 }
    );
  }
  if (fileName !== undefined && (typeof fileName !== "string" || fileName.trim() === "")) {
    return NextResponse.json({ error: "fileName must be a non-empty string" }, { status: 400 });
  }

  if (isHtmlPaste) {
    // HTML pastes are write/replace only and locked to board-only — reject
    // any attempt to change content, URL, or privacy.
    if (url !== undefined || (isPrivate !== undefined && isPrivate !== true)) {
      return NextResponse.json(
        { error: "HTML pastes can only be renamed, re-sorted, or deleted" },
        { status: 400 }
      );
    }
  } else {
    // Attachments inside a private item cannot be toggled to public — the
    // item privacy cascades down to its attachments.
    if (isPrivate === false && item.isPrivate) {
      return NextResponse.json(
        { error: "Cannot make attachment public while its item is private" },
        { status: 403 }
      );
    }
    if (isPrivate !== undefined) updates.isPrivate = isPrivate;
    if (url !== undefined) {
      // Same rule as the POST: the file route redirects the browser to this
      // value, so anything that isn't http(s) — javascript:, data: — must not
      // be storable. null/"" clears the link.
      const linkUrl = typeof url === "string" ? normalizeLinkInput(url) : url;
      if (linkUrl !== null && linkUrl !== "" && !parseHttpUrl(String(linkUrl))) {
        return NextResponse.json(
          { error: "Only http and https URLs are allowed" },
          { status: 400 }
        );
      }
      updates.url = linkUrl;
    }
  }

  const [updated] = await db
    .update(attachments)
    .set(updates)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)))
    .returning();

  if (!updated) {
    return NextResponse.json(
      { error: "Attachment not found" },
      { status: 404 }
    );
  }

  return NextResponse.json({ data: updated });
}

// DELETE /api/meetings/.../attachments/[attachmentId]
export async function DELETE(
  _request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      sectionId: string;
      itemId: string;
      attachmentId: string;
    }>;
  }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId, itemId, attachmentId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;

  // Verify the section belongs to this tenant-validated meeting
  const sectionCheck = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true },
  });
  if (!sectionCheck) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // Check item ownership — verify item belongs to correct section
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
  });
  if (!item || !canEditItem(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const [deleted] = await db
    .delete(attachments)
    .where(and(eq(attachments.id, attachmentId), eq(attachments.agendaItemId, itemId)))
    .returning();

  if (!deleted) {
    return NextResponse.json(
      { error: "Attachment not found" },
      { status: 404 }
    );
  }

  // Remove backing bytes after the row is gone (see removeAttachmentFiles).
  await removeAttachmentFiles([deleted], await getTenantId(), `[/api/meetings/${id}/.../attachments/${attachmentId}]`);

  return NextResponse.json({ data: deleted });
}
