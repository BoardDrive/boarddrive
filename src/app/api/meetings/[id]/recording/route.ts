/**
 * /api/meetings/[id]/recording — the meeting's recording, added only to
 * listen to while the minutes are typed (`meetingRecordings`). No transcript
 * is made and nothing reaches an AI vendor, so it is on every plan and needs
 * no capability; it is SUPERUSER-only like the Minute Maker's transcript and
 * recording, because a recording is everything the room said, closed session
 * included.
 *
 *   GET   the newest recording, shaped like `/transcript?format=lines` (no
 *         lines) so the minutes editor's player takes either; `recording:
 *         null` when there is none.
 *   POST  { youtubeUrl } | { audioStorageKey, audioMimeType } |
 *         { audioDriveFileId, audioMimeType } — the file ids are minted by
 *         /audio-upload-session (`purpose: "recording"`) and checked against
 *         this meeting here, as /generate-minutes checks them.
 */
import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { findMeeting } from "@/lib/api-helpers";
import { meetingRecordings } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { featureEnabled } from "@/lib/features-server";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { parseIncomingMinutesAudioKey } from "@/lib/storage/paths";
import { getFileParents } from "@/lib/google/drive";
import { credentialForTenant } from "@/lib/google/drive-credential";
import { youtubeAtTime, youtubeVideoId, type TranscriptPlayback } from "@/lib/minutes-source-window";

const TAG = "[/api/meetings/[id]/recording]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The same 90 days a Minute Maker recording is kept (AUDIO_RETENTION_DAYS). */
const RETENTION_DAYS = 90;

type RecordingRow = typeof meetingRecordings.$inferSelect;

/** Why a stored recording cannot be played, or null when it can. */
function unavailable(row: RecordingRow, youtubeOn: boolean): string | null {
  if (row.audioStorageKey && (!row.audioExpiresAt || row.audioExpiresAt.getTime() <= Date.now())) {
    return "This recording was deleted after 90 days, as the district's retention requires. Add it again to keep listening.";
  }
  if (row.youtubeUrl && !youtubeOn) {
    return "YouTube video playback is switched off for this district (Settings → Minutes Tools).";
  }
  return null;
}

function playbackOf(row: RecordingRow): TranscriptPlayback | null {
  if (row.audioStorageKey || row.audioDriveFileId) return { kind: "audio" };
  const videoId = row.youtubeUrl ? youtubeVideoId(row.youtubeUrl) : null;
  return videoId ? { kind: "youtube", videoId } : null;
}

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  const db = await getTenantDb();

  const [row] = await db
    .select()
    .from(meetingRecordings)
    .where(eq(meetingRecordings.meetingId, id))
    .orderBy(desc(meetingRecordings.createdAt))
    .limit(1);
  const headers = { "Cache-Control": "private, no-store" };
  if (!row) return NextResponse.json({ recording: null }, { headers });

  const youtubeOn = row.youtubeUrl ? await featureEnabled("minutesYoutubePlaybackEnabled") : true;
  const blocked = unavailable(row, youtubeOn);
  const playback = blocked ? null : playbackOf(row);
  return NextResponse.json(
    {
      recording: {
        id: row.id,
        kind: row.youtubeUrl ? "youtube" : "audio",
        createdAt: row.createdAt,
        unavailable: blocked ?? (playback ? null : "This recording can't be played."),
      },
      // The player's own shape (/transcript?format=lines), with no lines.
      transcript: { id: row.id, source: "recording", durationSeconds: null, timed: false },
      lines: [],
      youtubeUrl: row.youtubeUrl,
      playback,
      videoOffsetMs: 0,
    },
    { headers },
  );
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  if (!UUID_RE.test(id)) return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  const db = await getTenantDb();

  const meetingResult = await findMeeting(db, id, { id: true, driveFolderId: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const body = (await request.json().catch(() => null)) as {
    youtubeUrl?: unknown;
    audioStorageKey?: unknown;
    audioDriveFileId?: unknown;
    audioMimeType?: unknown;
  } | null;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const youtubeUrl = str(body?.youtubeUrl);
  const storageKey = str(body?.audioStorageKey);
  const driveFileId = str(body?.audioDriveFileId);
  const mimeType = str(body?.audioMimeType);
  if ([youtubeUrl, storageKey, driveFileId].filter(Boolean).length !== 1) {
    return NextResponse.json(
      { error: "Send exactly one of youtubeUrl, audioStorageKey or audioDriveFileId" },
      { status: 400 },
    );
  }
  if (mimeType && !/^(audio|video)\/[\w.+-]+$/.test(mimeType)) {
    return NextResponse.json({ error: "audioMimeType must be an audio or video type" }, { status: 400 });
  }

  let values: typeof meetingRecordings.$inferInsert;
  if (youtubeUrl) {
    // Only a link that resolves to a YouTube video is kept, so a stored value
    // can never become a link to another host.
    if (!youtubeVideoId(youtubeUrl) || !youtubeAtTime(youtubeUrl, 0)) {
      return NextResponse.json({ error: "Paste a youtube.com or youtu.be link to the meeting's video" }, { status: 400 });
    }
    values = { meetingId: id, youtubeUrl, createdBy: auth.user.id };
  } else if (storageKey) {
    // Minted by /audio-upload-session for THIS meeting; the parser also keeps
    // it inside this district's prefix.
    let parsed: { meetingId: string } | null;
    try {
      parsed = parseIncomingMinutesAudioKey(storageKey, tenantId);
    } catch {
      parsed = null;
    }
    if (!parsed || parsed.meetingId !== id) {
      return NextResponse.json({ error: "That file does not belong to this meeting" }, { status: 403 });
    }
    values = {
      meetingId: id,
      audioStorageKey: storageKey,
      audioMimeType: mimeType,
      audioExpiresAt: new Date(Date.now() + RETENTION_DAYS * 24 * 60 * 60 * 1000),
      createdBy: auth.user.id,
    };
  } else {
    // A Drive file must sit in this meeting's folder, where the upload
    // session put it — otherwise any file the service account can read could
    // be streamed back through this meeting.
    if (!meeting.driveFolderId) {
      return NextResponse.json({ error: "This meeting has no Drive folder for the recording" }, { status: 400 });
    }
    try {
      const parents = await getFileParents(await credentialForTenant(tenantId), driveFileId!);
      if (!parents.includes(meeting.driveFolderId)) {
        return NextResponse.json({ error: "That file does not belong to this meeting" }, { status: 403 });
      }
    } catch (err) {
      console.error(`${TAG} Drive metadata lookup failed:`, err);
      return NextResponse.json({ error: "Could not check the recording in Google Drive" }, { status: 502 });
    }
    values = { meetingId: id, audioDriveFileId: driveFileId, audioMimeType: mimeType, createdBy: auth.user.id };
  }

  const [row] = await db.insert(meetingRecordings).values(values).returning({ id: meetingRecordings.id });
  return NextResponse.json({ recording: { id: row.id } });
}
