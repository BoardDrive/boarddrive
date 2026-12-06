/**
 * GET /api/meetings/[id]/recording/audio?recordingId=…
 *
 * Streams a recording added only to listen to (`meetingRecordings`), range-
 * aware like the Minute Maker's /transcript/audio. An upload past its 90 days
 * answers 410 even before the orphan sweep deletes it. SUPERUSER-only, no
 * capability: see /recording.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { meetingRecordings } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { serveStoredFile } from "@/lib/storage/files";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { missingTenantResponse } from "@/lib/storage/tenant";

const TAG = "[/api/meetings/[id]/recording/audio]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function playableType(mime: string | null): string {
  return mime && /^(audio|video)\/[\w.+-]+$/.test(mime) ? mime : "audio/mpeg";
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const recordingId = request.nextUrl.searchParams.get("recordingId");
  if (!UUID_RE.test(id) || !recordingId || !UUID_RE.test(recordingId)) {
    return NextResponse.json({ error: "Invalid meeting or recording id" }, { status: 400 });
  }
  const db = await getTenantDb();
  const [row] = await db
    .select()
    .from(meetingRecordings)
    .where(and(eq(meetingRecordings.id, recordingId), eq(meetingRecordings.meetingId, id)));
  if (!row || (!row.audioStorageKey && !row.audioDriveFileId)) {
    return NextResponse.json({ error: "No audio is stored for this recording" }, { status: 404 });
  }
  if (row.audioStorageKey && (!row.audioExpiresAt || row.audioExpiresAt.getTime() <= Date.now())) {
    return NextResponse.json(
      { error: "This recording was deleted after 90 days, as the district's retention requires" },
      { status: 410 },
    );
  }
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  try {
    return await serveStoredFile({
      request,
      tenantId,
      ref: row.audioStorageKey
        ? { kind: "hosted", provider: DEFAULT_STORAGE_PROVIDER, key: row.audioStorageKey }
        : { kind: "drive", driveFileId: row.audioDriveFileId! },
      fileSize: 0,
      contentType: playableType(row.audioMimeType),
      disposition: "inline",
      cacheControl: "private, no-store",
    });
  } catch (err) {
    console.error(`${TAG} failed to stream recording ${recordingId}:`, err);
    return NextResponse.json({ error: "Failed to retrieve the recording" }, { status: 502 });
  }
}
