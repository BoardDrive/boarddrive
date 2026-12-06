import { NextRequest, NextResponse } from "next/server";
import { readJson, findMeeting } from "@/lib/api-helpers";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments, agendaItems, sections } from "@/lib/db/schema";
import { eq, and, asc } from "drizzle-orm";
import { requireAuth, getAuthUser } from "@/lib/api-auth";
import { canAddAttachment, canViewItem, canViewPrivateSection, canViewPrivateAttachmentForItem } from "@/lib/permissions";
import { hideAiForViewer, mapAttachmentForViewer, meetingAccessDenied } from "@/lib/db/queries";
import { featureEnabled } from "@/lib/features-server";
import { getTenantId } from "@/lib/tenant";
import { start } from "workflow/api";
import { attachmentSummaryWorkflow } from "@/ee";
import { HTML_PASTE_MIME } from "@/lib/types";
import { sanitizeHtmlPaste, HtmlPasteValidationError } from "@/lib/html-paste";
import { normalizeLinkInput, parseHttpUrl } from "@/lib/attachments/url";
import { hasStoredBytes } from "@/lib/storage/file-ref";

// GET /api/meetings/.../items/[itemId]/attachments
export async function GET(
  _request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      sectionId: string;
      itemId: string;
    }>;
  }
) {
  const { id, sectionId, itemId } = await params;
  const user = await getAuthUser();
  const db = await getTenantDb();

  // Verify meeting belongs to tenant
  const meetingResult = await findMeeting(db, id, { id: true, status: true, date: true, time: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;
  // Hide DRAFT/REVIEW attachment metadata from callers who can't view the
  // meeting — canViewItem below passes for anonymous callers on its own. Also
  // applies the district privacy switch and the publish-delay embargo.
  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  // Verify the section belongs to this tenant-validated meeting
  const section = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!section) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  if (section.isPrivate && !canViewPrivateSection(user)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify item belongs to the correct section
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
    columns: { id: true, isPrivate: true, createdBy: true },
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  if (item.isPrivate && !canViewPrivateSection(user)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // STAFF on non-PUBLISHED meetings can only see attachments on their own items.
  if (!canViewItem(user, { createdBy: item.createdBy }, meeting.status)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const rows = await db.query.attachments.findMany({
    where: eq(attachments.agendaItemId, itemId),
    orderBy: [asc(attachments.sortOrder)],
  });

  // Filter private attachments using the same policy as the file/summary routes:
  // canViewPrivateAttachmentForItem grants STAFF creators access to private
  // attachments on their own non-private items in public sections, but only
  // on non-PUBLISHED meetings.
  const attachmentCtx = {
    itemCreatedBy: item.createdBy,
    itemIsPrivate: item.isPrivate,
    sectionIsPrivate: section.isPrivate,
    meetingStatus: meeting.status,
  };
  // The same projection the agenda payload uses: no raw `storageKey` (it names
  // the tenant and the file's original, unredacted name), no `htmlContent`
  // (only the render route may serve raw paste content), and no description or
  // AI summary for roles that never see AI content.
  const hideAi = hideAiForViewer(user, meeting.status);
  const sanitized = rows
    .filter((a) => !a.isPrivate || canViewPrivateAttachmentForItem(user, attachmentCtx))
    .map((a) => mapAttachmentForViewer(a, hideAi));
  return NextResponse.json({ data: sanitized });
}

// POST /api/meetings/.../items/[itemId]/attachments
export async function POST(
  request: NextRequest,
  {
    params,
  }: {
    params: Promise<{
      id: string;
      sectionId: string;
      itemId: string;
    }>;
  }
) {
  const result = await requireAuth();
  if ("response" in result) return result.response;
  const db = await getTenantDb();

  const { id, sectionId, itemId } = await params;

  // Verify meeting belongs to tenant
  const meetingCheckResult = await findMeeting(db, id, { id: true });
  if ("response" in meetingCheckResult) return meetingCheckResult.response;

  // Verify the section belongs to this tenant-validated meeting.
  // isPrivate is read so new attachments inherit the section's privacy when
  // the caller doesn't specify one (keeps private-section content hidden).
  const sectionCheck = await db.query.sections.findFirst({
    where: and(eq(sections.id, sectionId), eq(sections.meetingId, id)),
    columns: { id: true, isPrivate: true },
  });
  if (!sectionCheck) {
    return NextResponse.json({ error: "Section not found" }, { status: 404 });
  }

  // Check item ownership — verify item belongs to correct section
  const item = await db.query.agendaItems.findFirst({
    where: and(eq(agendaItems.id, itemId), eq(agendaItems.sectionId, sectionId)),
  });
  if (!item) {
    return NextResponse.json({ error: "Item not found" }, { status: 404 });
  }

  if (!canAddAttachment(result.user, item.createdBy)) {
    return NextResponse.json({ error: "Insufficient permissions" }, { status: 403 });
  }

  const bodyResult = await readJson(request);
  if ("response" in bodyResult) return bodyResult.response;
  const body = bodyResult.body;
  const {
    fileName,
    driveFileId,
    mimeType,
    fileSize,
    sortOrder,
    isPrivate,
    url,
    htmlContent,
  } = body;

  if (!fileName || !mimeType || sortOrder === undefined) {
    return NextResponse.json(
      { error: "Missing required fields: fileName, mimeType, sortOrder" },
      { status: 400 }
    );
  }

  // This route creates link and HTML-paste attachments only. It must never
  // bind a Drive file, because it has no way to prove the id belongs to this
  // district: the platform service account is a member of every district's
  // Shared Drive, so any id it can see would be accepted, stored, and later
  // streamed by /api/attachments/[id]/file or trashed on DELETE.
  //
  // Drive-backed attachments are created by /api/drive/ingest,
  // /api/drive/copy-from-drive, and /api/drive/upload, which put the bytes in
  // this meeting's own draft folder and verify the parentage before ingesting.
  // The client sends driveFileId: "" here for links, so only a non-empty value
  // is an error — and it is rejected loudly rather than dropped, so a caller
  // that thinks it attached a Drive file finds out.
  if (typeof driveFileId === "string" && driveFileId.trim() !== "") {
    return NextResponse.json(
      {
        error:
          "driveFileId cannot be set here — upload through /api/drive/upload or /api/drive/ingest, which verify the file belongs to this district",
      },
      { status: 400 }
    );
  }

  // HTML paste branch: sanitize, force privacy, skip URL/Drive logic.
  if (mimeType === HTML_PASTE_MIME) {
    let sanitized;
    try {
      sanitized = sanitizeHtmlPaste(typeof htmlContent === "string" ? htmlContent : "");
    } catch (err) {
      if (err instanceof HtmlPasteValidationError) {
        return NextResponse.json({ error: err.message }, { status: 400 });
      }
      throw err;
    }

    const [attachment] = await db
      .insert(attachments)
      .values({
        agendaItemId: itemId,
        fileName,
        driveFileId: null,
        mimeType: HTML_PASTE_MIME,
        fileSize: sanitized.byteLength,
        sortOrder,
        // HTML pastes are board-only by design — never expose to public, even
        // if a caller sets isPrivate=false.
        isPrivate: true,
        url: null,
        htmlContent: sanitized.html,
        description: null,
      })
      .returning();

    return NextResponse.json({ data: attachment }, { status: 201 });
  }

  // URL attachments are stored as given — the server never fetches them.
  //
  // This used to request the page and scrape its <title> into `description`.
  // That made the route an SSRF primitive: the only guard was a denylist of
  // hostname *strings*, which a decimal-encoded IP (http://2130706433/), an
  // IPv4-mapped IPv6 literal, or simply a public hostname whose A record
  // points somewhere private all walk straight past — and `redirect: "follow"`
  // meant even a clean first hop could land anywhere. It also read the whole
  // response into memory before slicing, so a large body could exhaust the
  // function. Auto-filling a title the user can type themselves does not pay
  // for that, so the fetch is gone rather than hardened.
  // "www.example.com" is what people type; give it the https:// they meant.
  const linkUrl = typeof url === "string" ? normalizeLinkInput(url) : url;
  const parsed = linkUrl ? parseHttpUrl(String(linkUrl)) : null;
  if (linkUrl && !parsed) {
    return NextResponse.json(
      { error: "Only http and https URLs are allowed" },
      { status: 400 }
    );
  }
  const description: string | null = null;

  const [attachment] = await db
    .insert(attachments)
    .values({
      agendaItemId: itemId,
      fileName,
      // Always null — see the driveFileId rejection above.
      driveFileId: null,
      mimeType,
      fileSize: fileSize || 0,
      sortOrder,
      // Privacy cascades from the parent: if the item or its section is
      // private the attachment is forced private regardless of what the
      // caller asked for. Otherwise honor the caller's choice, falling back
      // to public.
      isPrivate:
        item.isPrivate ||
        sectionCheck.isPrivate ||
        isPrivate === true,
      url: linkUrl ? String(linkUrl) : null,
      description,
    })
    .returning();

  // Kick off background AI summary for Drive-backed attachments on Pro plan
  if (hasStoredBytes(attachment)) {
    if (await featureEnabled("aiAttachmentSummaryEnabled")) {
      const tenantId = await getTenantId();
      if (tenantId) {
        const itemWithTitle = await db.query.agendaItems.findFirst({
          where: eq(agendaItems.id, itemId),
          columns: { title: true },
        });
        try {
          await start(attachmentSummaryWorkflow, [{
            attachmentId: attachment.id,
            driveFileId: attachment.driveFileId,
            mimeType: attachment.mimeType,
            fileName: attachment.fileName,
            itemTitle: itemWithTitle?.title ?? "",
            tenantId,
          }]);
          console.log(`[attachment-upload] Workflow started for attachment ${attachment.id}`);
        } catch (err) {
          console.error(`[attachment-upload] Failed to start summary workflow for ${attachment.id}:`, err);
        }
      }
    } else {
      console.log(`[attachment-upload] Skipping summary workflow — plan not Pro`);
    }
  }

  return NextResponse.json({ data: attachment }, { status: 201 });
}
