import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { agendaItems, attachments, meetings, sections } from "@/lib/db/schema";
import { eq, sql } from "drizzle-orm";
import { getAuthUser } from "@/lib/api-auth";
import { attachmentAccessDenied, isPrivateAttachment } from "@/lib/attachments/attachment-access";
import { meetingAccessDenied } from "@/lib/db/queries";
import { exportFileAsPdfStream } from "@/lib/google/drive";
import { credentialForTenant, type DriveCredential } from "@/lib/google/drive-credential";
import { isMissingDriveFile } from "@/lib/google/drive-missing-file";
import { serveDriveFileWithRange } from "@/lib/google/serve-drive-file";
import { officePdfFor } from "@/lib/google/office-pdf";
import { isConvertibleOfficeType } from "@/lib/office-preview";
import { getTenantId } from "@/lib/tenant";
import { fileRef } from "@/lib/storage/file-ref";
import { serveStoredFile } from "@/lib/storage/files";
import { hostedStorageUnavailableResponse } from "@/lib/storage/tenant";
import { HostedStorageUnavailableError } from "@/lib/storage/types";
import { isInlineSafeType } from "@/lib/attachments/content-type";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ attachmentId: string }> }
) {
  const { attachmentId } = await params;
  const db = await getTenantDb();

  // The attachment and the parent chain its access check needs, by column.
  // pdf.js fetches a document in many Range requests and each one runs this,
  // so it reads only what the gate and the response use — not the item and
  // section text, the meeting's podcast script, or a paste's HTML body (only
  // whether one exists, which is what fileRef() asks). The viewer is resolved
  // alongside rather than after it.
  const [rows, viewer] = await Promise.all([
    db
      .select({
        fileName: attachments.fileName,
        fileSize: attachments.fileSize,
        isPrivate: attachments.isPrivate,
        mimeType: attachments.mimeType,
        driveFileId: attachments.driveFileId,
        storageKey: attachments.storageKey,
        storageProvider: attachments.storageProvider,
        url: attachments.url,
        hasHtmlContent: sql<boolean>`(${attachments.htmlContent} is not null and ${attachments.htmlContent} <> '')`,
        itemIsPrivate: agendaItems.isPrivate,
        itemCreatedBy: agendaItems.createdBy,
        sectionIsPrivate: sections.isPrivate,
        meetingId: meetings.id,
        meetingStatus: meetings.status,
        meetingDate: meetings.date,
        meetingTime: meetings.time,
      })
      .from(attachments)
      .innerJoin(agendaItems, eq(attachments.agendaItemId, agendaItems.id))
      .innerJoin(sections, eq(agendaItems.sectionId, sections.id))
      .innerJoin(meetings, eq(sections.meetingId, meetings.id))
      .where(eq(attachments.id, attachmentId))
      .limit(1),
    getAuthUser(),
  ]);
  const row = rows[0];

  if (!row) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const attachment = {
    ...row,
    // fileRef() only tests the paste body for presence.
    htmlContent: row.hasHtmlContent ? "present" : null,
    agendaItem: {
      isPrivate: row.itemIsPrivate,
      createdBy: row.itemCreatedBy,
      section: {
        isPrivate: row.sectionIsPrivate,
        // id: FREE's full portal is per meeting (getPublicArchiveMode).
        meeting: { id: row.meetingId, status: row.meetingStatus, date: row.meetingDate, time: row.meetingTime },
      },
    },
  };

  const meeting = attachment.agendaItem.section.meeting;
  const accessFacts = {
    isPrivate: attachment.isPrivate,
    itemIsPrivate: attachment.agendaItem.isPrivate,
    itemCreatedBy: attachment.agendaItem.createdBy,
    sectionIsPrivate: attachment.agendaItem.section.isPrivate,
    meeting,
  };
  const isPrivateContent = isPrivateAttachment(accessFacts);

  // Meeting reachability (archive mode, embargo), then membership, STAFF's
  // own-items rule and private content — one shared rule, so "Ask this
  // document" cannot read a file this route would refuse.
  if (await attachmentAccessDenied(accessFacts, viewer)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Only a file an ANONYMOUS visitor could fetch right now may be marked
  // shareable. The private/status test alone is not that question: on a
  // district that requires sign-in (hideFromPublic), or a meeting still under
  // its publicViewDelayHours embargo, a signed-in reader gets a response that a
  // shared cache would then hand to anonymous requests for the same URL without
  // ever reaching meetingAccessDenied above. An anonymous caller has already
  // passed that gate as themselves, so only a signed-in one needs the re-check.
  const isPublicFile =
    !isPrivateContent &&
    meeting.status === "PUBLISHED" &&
    (!viewer || !(await meetingAccessDenied(meeting, null)));

  // Private/unpublished files must not land in the service worker or a shared
  // browser cache — those survive logout. Public published files may be cached,
  // but only briefly at the edge and with no stale-while-revalidate: nothing
  // purges this cache, so s-maxage IS how long a file stays downloadable after
  // it is unpublished, marked private or deleted. It used to be a day plus a
  // day of stale serving.
  const cacheControl = isPublicFile
    ? "public, max-age=300, s-maxage=60"
    : "private, no-store";

  const ref = fileRef(attachment);
  // Set once the Drive branch has a credential and a district, so a failed
  // read can be told apart from a broken connection below.
  let driveRead: { cred: DriveCredential; tenantId: string } | null = null;

  try {
    // getTenantDb() above already threw if there were no tenant context, so
    // this route always has one — public/anonymous viewers included, since
    // the tenant is which district's site this is, not who is signed in.
    const tenantId = await getTenantId();

    // hosted → drive → link → 404. fileRef already prefers stored bytes over
    // url, but the route still branches in this order so a hosted+url row
    // cannot open-redirect.
    if (ref?.kind === "hosted") {
      if (!tenantId) {
        return NextResponse.json({ error: "Tenant context is required" }, { status: 500 });
      }
      // Stored-XSS hardening: only an allow-list of passive types is shown
      // inline from this origin. Every other type — any +xml subtype, HTML,
      // SVG, or one stored before the type was derived from the file name — is
      // forced to download AND served under a sandbox CSP, so embedded scripts
      // can never run in our context regardless of the ?download flag.
      const isActiveDocument = !isInlineSafeType(attachment.mimeType);
      const isDownload =
        request.nextUrl.searchParams.get("download") === "1" || isActiveDocument;
      const asciiFallback = attachment.fileName
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\]/g, "_");
      const disposition = `${isDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`;
      return await serveStoredFile({
        request,
        ref,
        tenantId,
        fileSize: attachment.fileSize,
        contentType: attachment.mimeType,
        disposition,
        cacheControl,
        // pdf.js fires dozens of Range requests per view; without this each one
        // costs a metadata round trip. Sound because an attachment's object is
        // written once under a fresh key before its size is recorded, and is
        // never rewritten while the row points at it.
        immutableSize: true,
        extraHeaders: isActiveDocument
          ? { "Content-Security-Policy": "sandbox" }
          : undefined,
      });
    }

    if (ref?.kind === "drive") {
      if (!tenantId) {
        return NextResponse.json({ error: "Tenant context is required" }, { status: 500 });
      }
      const cred = await credentialForTenant(tenantId);
      driveRead = { cred, tenantId };

      // Google Workspace native files must be exported; regular files are downloaded directly
      const isGoogleNative = attachment.mimeType.startsWith(
        "application/vnd.google-apps."
      );

      const serveMimeType = isGoogleNative ? "application/pdf" : attachment.mimeType;

      // Same allow-list as the hosted branch (see above).
      const isActiveDocument = !isInlineSafeType(serveMimeType);

      const isDownload =
        request.nextUrl.searchParams.get("download") === "1" || isActiveDocument;
      const asciiFallback = attachment.fileName
        .replace(/[^\x20-\x7e]/g, "_")
        .replace(/["\\]/g, "_");
      const disposition = `${isDownload ? "attachment" : "inline"}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`;

      const extraHeaders: Record<string, string> = {};
      if (isActiveDocument) {
        extraHeaders["Content-Security-Policy"] = "sandbox";
      }

      // The viewer's preview of a Word/Excel/PowerPoint file: converted to PDF
      // here, under the district's credential, because the reader has no Drive
      // access of their own (see src/lib/office-preview.ts). A plain request
      // still gets the original file, so Download is unchanged.
      if (
        request.nextUrl.searchParams.get("as") === "pdf" &&
        isConvertibleOfficeType(attachment.mimeType)
      ) {
        const pdf = await officePdfFor(cred, tenantId, ref.driveFileId, attachment.mimeType);
        const pdfName = attachment.fileName.replace(/\.[^.]+$/, "") + ".pdf";
        const pdfAscii = pdfName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
        return new NextResponse(new Uint8Array(pdf), {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `inline; filename="${pdfAscii}"; filename*=UTF-8''${encodeURIComponent(pdfName)}`,
            "Content-Length": String(pdf.length),
            "Cache-Control": cacheControl,
            "X-Content-Type-Options": "nosniff",
          },
        });
      }

      if (isGoogleNative) {
        const { stream, contentLength } = await exportFileAsPdfStream(cred, ref.driveFileId);
        const headers: Record<string, string> = {
          "Content-Type": serveMimeType,
          "Content-Disposition": disposition,
          "Cache-Control": cacheControl,
          "X-Content-Type-Options": "nosniff",
          ...extraHeaders,
        };
        if (contentLength) headers["Content-Length"] = contentLength;
        return new NextResponse(stream, { headers });
      }

      return await serveDriveFileWithRange({
        request,
        cred,
        driveFileId: ref.driveFileId,
        fileSize: attachment.fileSize,
        contentType: serveMimeType,
        disposition,
        cacheControl,
        extraHeaders,
      });
    }

    if (ref?.kind === "link") {
      try {
        const parsed = new URL(ref.url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return NextResponse.json({ error: "Invalid URL" }, { status: 400 });
        }
      } catch {
        return NextResponse.json({ error: "Invalid URL" }, { status: 400 });
      }
      return NextResponse.redirect(ref.url);
    }

    return NextResponse.json({ error: "Not found" }, { status: 404 });
  } catch (err) {
    if (err instanceof HostedStorageUnavailableError) return hostedStorageUnavailableResponse();
    // The file was deleted or moved out of the district's Shared Drive, and
    // the connection itself is fine (isMissingDriveFile checks the root
    // folder). Say so with a 404: a 502 blames the connection and invites
    // crawlers such as DocAccess to keep retrying.
    if (
      ref?.kind === "drive" &&
      driveRead &&
      (await isMissingDriveFile(err, driveRead.cred, driveRead.tenantId))
    ) {
      console.warn(
        `[/api/attachments/${attachmentId}/file] Drive file ${ref.driveFileId} is no longer in the district's Drive`
      );
      return NextResponse.json(
        { error: "This file is no longer in the district's Google Drive" },
        { status: 404 }
      );
    }
    console.error(`[/api/attachments/${attachmentId}/file] Failed to fetch attachment:`, err);
    const message =
      ref?.kind === "drive"
        ? "This district's Google Drive connection needs attention"
        : "Failed to retrieve file";
    return NextResponse.json(
      { error: message },
      { status: 502 }
    );
  }
}
