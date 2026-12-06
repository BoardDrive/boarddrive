/**
 * GET /api/meetings/[id]/transcript/audio?transcriptId=…
 *
 * Streams the recording a Minute Maker run was transcribed from, so the
 * Transcript dialog can play the part of the meeting an entry was written
 * from. Range-aware: an <audio> element seeks by asking for a byte range, and
 * the dialog starts every play mid-recording.
 *
 * An uploaded recording is kept for 90 days (`audioExpiresAt`); after that
 * the orphan sweep deletes it, and this answers 410 even before the sweep has
 * run, so playback ends on the date the district chose rather than whenever
 * the cron next comes round. A Drive recording is the district's own file and
 * has no expiry here.
 *
 * SUPERUSER-only, like the transcript itself: the recording is everything the
 * room said, closed session included.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { meetingTranscripts } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { serveStoredFile } from "@/lib/storage/files";
import { DEFAULT_STORAGE_PROVIDER } from "@/lib/storage/types";
import { missingTenantResponse } from "@/lib/storage/tenant";

const TAG = "[/api/meetings/[id]/transcript/audio]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only audio/video types are echoed back; anything else plays as MPEG. */
function playableType(mime: string | null): string {
  return mime && /^(audio|video)\/[\w.+-]+$/.test(mime) ? mime : "audio/mpeg";
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
  if (gate) return gate;
  const db = await getTenantDb();

  const transcriptId = request.nextUrl.searchParams.get("transcriptId");
  if (!UUID_RE.test(id) || !transcriptId || !UUID_RE.test(transcriptId)) {
    return NextResponse.json({ error: "Invalid meeting or transcript id" }, { status: 400 });
  }

  const [row] = await db
    .select({
      audioStorageKey: meetingTranscripts.audioStorageKey,
      audioDriveFileId: meetingTranscripts.audioDriveFileId,
      audioMimeType: meetingTranscripts.audioMimeType,
      audioExpiresAt: meetingTranscripts.audioExpiresAt,
    })
    .from(meetingTranscripts)
    .where(and(eq(meetingTranscripts.id, transcriptId), eq(meetingTranscripts.meetingId, id)));

  if (!row || (!row.audioStorageKey && !row.audioDriveFileId)) {
    return NextResponse.json({ error: "No recording is stored for this transcript" }, { status: 404 });
  }
  if (row.audioStorageKey && (!row.audioExpiresAt || row.audioExpiresAt.getTime() <= Date.now())) {
    return NextResponse.json(
      { error: "This recording was deleted after 90 days, as the district's retention requires" },
      { status: 410 }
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
      // No size is stored; the helper asks the store for the true one.
      fileSize: 0,
      contentType: playableType(row.audioMimeType),
      disposition: "inline",
      // Verbatim meeting audio: never in a shared cache.
      cacheControl: "private, no-store",
    });
  } catch (err) {
    console.error(`${TAG} failed to stream transcript ${transcriptId}:`, err);
    return NextResponse.json({ error: "Failed to retrieve the recording" }, { status: 502 });
  }
}
