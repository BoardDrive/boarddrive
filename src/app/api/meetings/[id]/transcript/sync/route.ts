/**
 * POST /api/meetings/[id]/transcript/sync
 *
 * Saves how far a YouTube video runs ahead of its transcript, for one run —
 * `meeting_transcripts.video_offset_ms`. Set from the Transcript dialog: the
 * superuser plays the video, clicks the line they hear start, and the dialog
 * sends the difference. Every later seek, highlight and "Open on YouTube" for
 * that run adds it.
 *
 * Body: { transcriptId, offsetMs } — offsetMs may be negative (captions that
 * run late), bounded to ±MAX_OFFSET_MS. Zero resets it.
 *
 * SUPERUSER, like every transcript route. Writes nothing the minutes read.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { meetingTranscripts } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { MAX_VIDEO_OFFSET_MS } from "@/lib/minutes-source-window";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
  if (gate) return gate;
  // The offset only matters to the YouTube player, which is a beta.
  const playbackGate = await requireFeature("minutesYoutubePlaybackEnabled");
  if (playbackGate) return playbackGate;

  const body = (await request.json().catch(() => null)) as { transcriptId?: unknown; offsetMs?: unknown } | null;
  const transcriptId = body?.transcriptId;
  const offsetMs = body?.offsetMs;
  if (
    !UUID_RE.test(id) ||
    typeof transcriptId !== "string" ||
    !UUID_RE.test(transcriptId) ||
    typeof offsetMs !== "number" ||
    !Number.isInteger(offsetMs) ||
    Math.abs(offsetMs) > MAX_VIDEO_OFFSET_MS
  ) {
    return NextResponse.json(
      { error: "Send transcriptId and a whole-millisecond offsetMs within three hours" },
      { status: 400 }
    );
  }

  const db = await getTenantDb();
  const [row] = await db
    .update(meetingTranscripts)
    .set({ videoOffsetMs: offsetMs })
    .where(and(eq(meetingTranscripts.id, transcriptId), eq(meetingTranscripts.meetingId, id)))
    .returning({ videoOffsetMs: meetingTranscripts.videoOffsetMs });
  if (!row) return NextResponse.json({ error: "Transcript not found" }, { status: 404 });

  return NextResponse.json({ videoOffsetMs: row.videoOffsetMs });
}
