/**
 * POST /api/meetings/[id]/audio-upload-session
 *
 * Starts the browser's direct upload of a Minute Maker recording, to wherever
 * this district writes files today. The bytes never pass through a function,
 * which is what gets typical 100–200 MB recordings past Vercel's request body
 * limit.
 *
 * The destination follows `fileWritesTo` (driveWritesEnabled), NOT whether the
 * meeting has a Drive folder. A folder id records where a meeting's files went
 * in the past: deciding on it kept writing recordings into Drive after a
 * district disconnected, and refused a district that had never connected one
 * even though it had hosted storage.
 *
 * Also the upload behind a recording added only to listen to
 * (`purpose: "recording"`, then POST /recording): that needs no transcript and
 * no AI, so it skips the Minute Maker's capability gate and keeps the role.
 *
 * Flow:
 *   1. Client POSTs { fileName, mimeType, size, purpose? }.
 *   2a. Drive: we create a resumable session under the meeting's draft folder
 *       and answer { target: "drive", sessionUri }. The client PUTs the bytes
 *       to Google and passes the new file's id to /generate-minutes as
 *       `audioDriveFileId`.
 *   2b. Hosted: we presign a PUT into the district's bucket and answer
 *       { target: "hosted", pathname, url, headers }. The client PUTs the bytes
 *       there and passes `pathname` to /generate-minutes as `audioStorageKey`.
 *       The key is chosen here, never by the caller, and carries the meeting
 *       id so /generate-minutes can check the recording belongs to it.
 */
import { NextRequest, NextResponse } from "next/server";
import { getTenantDb } from "@/lib/db/tenant-db";
import { meetings } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import {
  createResumableUploadSession,
  resolveMeetingDraftFolder,
} from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { getTenantId } from "@/lib/tenant";
import { driveWritesEnabled } from "@/lib/storage/writes-to";
import { tenantHostedStorageAvailable, tenantStore } from "@/lib/storage/tenant-store";
import { incomingMinutesAudioPath } from "@/lib/storage/paths";
import { MAX_AUDIO_UPLOAD_BYTES } from "@/lib/constants";

/** Presigned PUT lifetime. Long enough for a large recording on a slow link. */
const UPLOAD_WINDOW_SECONDS = 60 * 60;

const ALLOWED_AUDIO_MIME = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/wav",
  "audio/x-wav",
  "audio/webm",
  "audio/ogg",
  "video/mp4",
  "video/webm",
]);

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const body = (await request.json().catch(() => null)) as
    | { fileName?: string; mimeType?: string; size?: unknown; purpose?: unknown }
    | null;
  if (body?.purpose !== "recording") {
    const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
    if (gate) return gate;
  }
  const db = await getTenantDb();

  const { id } = await params;
  const fileName = body?.fileName?.trim();
  const mimeType = body?.mimeType?.trim();
  if (!fileName || !mimeType) {
    return NextResponse.json({ error: "fileName and mimeType are required" }, { status: 400 });
  }
  if (!ALLOWED_AUDIO_MIME.has(mimeType)) {
    return NextResponse.json(
      { error: `Unsupported audio mime type: ${mimeType}` },
      { status: 400 }
    );
  }

  const meeting = await db.query.meetings.findFirst({
    where: eq(meetings.id, id),
  });
  if (!meeting) return NextResponse.json({ error: "Meeting not found" }, { status: 404 });

  const tenantId = await getTenantId();
  if (!tenantId) {
    return NextResponse.json({ error: "Tenant context missing" }, { status: 400 });
  }

  if (!(await driveWritesEnabled(tenantId))) {
    if (!(await tenantHostedStorageAvailable(tenantId))) {
      return NextResponse.json(
        { error: "This district has no file storage set up. Connect Google Drive in Settings to upload recordings." },
        { status: 409 }
      );
    }
    const size = body?.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0) {
      return NextResponse.json({ error: "size must be a positive whole number of bytes" }, { status: 400 });
    }
    if (size > MAX_AUDIO_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: `Recording exceeds the ${Math.round(MAX_AUDIO_UPLOAD_BYTES / (1024 * 1024))} MB upload limit.` },
        { status: 413 }
      );
    }
    try {
      const pathname = incomingMinutesAudioPath({
        tenantId,
        meetingId: meeting.id,
        uploadId: crypto.randomUUID(),
        fileName,
      });
      const url = await (await tenantStore(tenantId)).presignPut(pathname, {
        contentType: mimeType,
        contentLength: size,
        expiresInSeconds: UPLOAD_WINDOW_SECONDS,
      });
      return NextResponse.json({
        target: "hosted",
        pathname,
        url,
        headers: { "Content-Type": mimeType },
      });
    } catch (err) {
      console.error("[audio-upload-session] hosted presign failed:", err);
      return NextResponse.json({ error: "Could not prepare the upload" }, { status: 500 });
    }
  }

  try {
    // Must match what /generate-minutes resolves when it later validates
    // this same file id — both resolve from the same request-scoped tenant.
    const cred = await credentialForTenant(tenantId);
    const parentFolderId = await resolveMeetingDraftFolder(cred, meeting);

    // Forward the browser's origin so Google binds the resumable session to it
    // and returns CORS headers on the client's direct PUT.
    const origin = request.headers.get("origin") || request.nextUrl.origin;
    const { sessionUri } = await createResumableUploadSession(cred,
      fileName,
      mimeType,
      parentFolderId,
      origin
    );
    return NextResponse.json({ target: "drive", sessionUri });
  } catch (err) {
    console.error("[audio-upload-session] failed:", err);
    const message = err instanceof Error ? err.message : "Failed to create upload session";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
