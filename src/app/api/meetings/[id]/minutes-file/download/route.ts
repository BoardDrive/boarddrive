import { NextRequest, NextResponse } from "next/server";
import { getAuthUser } from "@/lib/api-auth";
import { meetingAccessDenied } from "@/lib/db/queries";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings, minutesFiles } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { exportFileAsPdfStream } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { fileRef } from "@/lib/storage/file-ref";
import { serveStoredFile, storedRefFromRow } from "@/lib/storage/files";
import { hostedStorageUnavailableResponse, missingTenantResponse } from "@/lib/storage/tenant";
import { HostedStorageUnavailableError } from "@/lib/storage/types";

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/meetings/[id]/minutes-file/download — stream the most recently
// uploaded approved minutes file as a download. Public, mirroring the public
// agenda PDF: anonymous visitors can print approved minutes from the archive.
// Auth is optional — anonymous callers are treated as PUBLIC and only ever
// receive non-private files for published meetings.
export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const db = await getTenantDb();

  const user = await getAuthUser();
  const role = user?.role ?? "PUBLIC";
  const isAdmin = role === "SUPERUSER" || role === "PLATFORM_ADMIN" || role === "ADMIN";

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
  });
  if (!meeting) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  if (await meetingAccessDenied(meeting, user)) {
    return NextResponse.json({ error: "Meeting not found" }, { status: 404 });
  }

  const files = await db.query.minutesFiles.findMany({
    where: eq(minutesFiles.meetingId, id),
    orderBy: (mf, { desc }) => [desc(mf.createdAt)],
  });

  const file = (isAdmin ? files : files.filter((f) => !f.isPrivate))[0];
  if (!file) {
    return NextResponse.json({ error: "No approved minutes found" }, { status: 404 });
  }

  try {
    const tenantId = await getTenantId();
    if (!tenantId) return missingTenantResponse();

    const asciiFallback = file.fileName
      .replace(/[^\x20-\x7e]/g, "_")
      .replace(/["\\]/g, "_");
    const disposition = `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`;

    const isGoogleNative = file.mimeType.startsWith("application/vnd.google-apps.");
    const ref = fileRef(file);
    if (ref?.kind === "drive" && isGoogleNative) {
      const cred = await credentialForTenant(tenantId);
      const { stream, contentLength } = await exportFileAsPdfStream(cred, ref.driveFileId);
      const headers: Record<string, string> = {
        "Content-Type": "application/pdf",
        "Content-Disposition": disposition,
        "Cache-Control": "private, max-age=0",
        "X-Content-Type-Options": "nosniff",
      };
      if (contentLength) headers["Content-Length"] = contentLength;
      return new NextResponse(stream, { headers });
    }

    const stored = storedRefFromRow(file, tenantId);
    if (!stored) {
      return NextResponse.json({ error: "No approved minutes found" }, { status: 404 });
    }

    return await serveStoredFile({
      request,
      ref: stored,
      tenantId,
      fileSize: file.fileSize,
      contentType: isGoogleNative ? "application/pdf" : file.mimeType,
      disposition,
      cacheControl: "private, max-age=0",
      // Same reasoning as the attachment route: the approved minutes object is
      // written once under a fresh key before its size is recorded.
      immutableSize: true,
    });
  } catch (err) {
    if (err instanceof HostedStorageUnavailableError) return hostedStorageUnavailableResponse();
    console.error(`[/api/meetings/${id}/minutes-file/download] failed:`, err);
    const message =
      fileRef(file)?.kind === "drive"
        ? "This district's Google Drive connection needs attention"
        : "Download failed — check server logs";
    return NextResponse.json({ error: message }, { status: fileRef(file)?.kind === "drive" ? 502 : 500 });
  }
}
