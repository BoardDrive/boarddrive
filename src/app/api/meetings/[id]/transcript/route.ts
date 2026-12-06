/**
 * GET /api/meetings/[id]/transcript
 *
 * Reads back the verbatim transcript the AI Minute Maker ran on. Defaults to
 * the latest run for the meeting; `?jobId=` pins a specific one, because a
 * re-run does not replace its predecessor (see `meetingTranscripts` in
 * src/lib/db/schema.ts).
 *
 *   ?format=json (default) — the row plus its timestamped segments
 *   ?format=text           — the archived text body, as a download
 *   ?format=meta           — the row without its segments (the minutes
 *                            dialog asking whether a re-run has one to use)
 *   ?format=lines          — readable timestamped lines, for the AI Minutes
 *                            drawer's Transcript dialog. Takes `from` / `to`
 *                            (ms) to answer one item's window, and returns
 *                            the YouTube URL the run came from, if any.
 *
 * `?transcriptId=` names a row directly. A segmented run records the
 * transcript it read in `jobs.result`, and a re-run on a stored transcript
 * writes no row of its own, so its job id finds nothing — the id does.
 */
import { findMeeting } from "@/lib/api-helpers";
import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { jobs, meetingTranscripts } from "@/lib/db/schema";
import {
  groupTranscriptLines,
  segmentsBetween,
  youtubeAtTime,
  youtubeVideoId,
  type TranscriptPlayback,
} from "@/lib/minutes-source-window";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { featureEnabled, requireFeature } from "@/lib/features-server";
import { getFileBuffer, storedRefFromRow } from "@/lib/storage/files";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { transcriptSegmentsFromRow } from "@/ee";

const TAG = "[/api/meetings/[id]/transcript]";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORMATS = ["json", "text", "meta", "lines"] as const;

/** A window's worth of lines is small; a whole meeting of word-level
 *  segments is not. Past this the caller is asked for a range. */
const MAX_LINES = 2_000;

/** A non-negative integer millisecond offset, or null when absent. */
function parseMs(raw: string | null): number | null | "invalid" {
  if (raw === null || raw === "") return null;
  if (!/^\d{1,9}$/.test(raw)) return "invalid";
  return Number(raw);
}

/** How the dialog can play this run back. See `TranscriptPlayback`. */
function playbackFor(
  row: { audioStorageKey: string | null; audioDriveFileId: string | null; audioExpiresAt: Date | null },
  youtubeUrl: string | null,
  /** `minutesYoutubePlaybackEnabled` — a beta granted per district. */
  youtubePlayback: boolean
): TranscriptPlayback {
  if (row.audioDriveFileId) return { kind: "audio" };
  if (row.audioStorageKey) {
    return row.audioExpiresAt && row.audioExpiresAt.getTime() > Date.now()
      ? { kind: "audio" }
      : { kind: "speech", reason: "recording-expired" };
  }
  const videoId = youtubeUrl ? youtubeVideoId(youtubeUrl) : null;
  if (videoId) return youtubePlayback ? { kind: "youtube", videoId } : { kind: "speech", reason: "youtube-not-enabled" };
  return { kind: "speech", reason: "no-recording" };
}

/** The YouTube URL in a job's request payload, or null. */
function youtubeUrlFromPayload(payload: string | null | undefined): string | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as { youtubeUrl?: unknown };
    const url = typeof parsed.youtubeUrl === "string" ? parsed.youtubeUrl : null;
    // Only a URL that resolves to a YouTube watch link leaves this route.
    return url && youtubeAtTime(url, 0) ? url : null;
  } catch {
    return null;
  }
}
type Format = (typeof FORMATS)[number];

function parseFormat(raw: string | null): Format | null {
  if (raw === null || raw === "") return "json";
  return FORMATS.find((f) => f === raw) ?? null;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  // SUPERUSER, the same floor `generate-minutes` puts on creating one.
  //
  // A transcript is not the agenda: it is every word the room said, produced
  // from a recording that does not stop at the closed-session door and that
  // nothing filters on the way in — src/lib/ai-privacy.ts trims what the model
  // is *told about the agenda*, and has no say over what the microphone heard.
  // So this can hold personnel discussion, student names, negotiation
  // strategy and anything said before someone remembered the recorder was on.
  // BOARD_MEMBER and BOARD_PRESIDENT may read a private agenda section, and
  // ADMIN may not; neither of those permissions is a decision about verbatim
  // audio, so this does not borrow them. It stays with the one role that could
  // already have this text emailed to itself.
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: (await params).id });
  if (gate) return gate;
  const db = await getTenantDb();

  const { id } = await params;
  if (!UUID_RE.test(id)) {
    return NextResponse.json({ error: "Invalid meeting id" }, { status: 400 });
  }

  const format = parseFormat(request.nextUrl.searchParams.get("format"));
  if (!format) {
    return NextResponse.json(
      { error: `format must be one of: ${FORMATS.join(", ")}` },
      { status: 400 }
    );
  }

  const jobId = request.nextUrl.searchParams.get("jobId");
  if (jobId !== null && !UUID_RE.test(jobId)) {
    return NextResponse.json({ error: "Invalid jobId" }, { status: 400 });
  }
  const transcriptId = request.nextUrl.searchParams.get("transcriptId");
  if (transcriptId !== null && !UUID_RE.test(transcriptId)) {
    return NextResponse.json({ error: "Invalid transcriptId" }, { status: 400 });
  }
  const fromMs = parseMs(request.nextUrl.searchParams.get("from"));
  const toMs = parseMs(request.nextUrl.searchParams.get("to"));
  if (fromMs === "invalid" || toMs === "invalid" || (fromMs !== null && toMs !== null && toMs <= fromMs)) {
    return NextResponse.json({ error: "from and to must be millisecond offsets with to > from" }, { status: 400 });
  }

  const meetingResult = await findMeeting(db, id, { id: true, date: true });
  if ("response" in meetingResult) return meetingResult.response;
  const meeting = meetingResult.meeting;

  const [transcript] = await db
    .select()
    .from(meetingTranscripts)
    .where(
      transcriptId
        ? and(eq(meetingTranscripts.meetingId, id), eq(meetingTranscripts.id, transcriptId))
        : jobId
          ? and(eq(meetingTranscripts.meetingId, id), eq(meetingTranscripts.jobId, jobId))
          : eq(meetingTranscripts.meetingId, id)
    )
    .orderBy(desc(meetingTranscripts.createdAt))
    .limit(1);

  if (!transcript) {
    return NextResponse.json({ error: "No transcript stored for this meeting" }, { status: 404 });
  }

  if (format === "text") {
    const tenantId = await getTenantId();
    if (!tenantId) return missingTenantResponse();

    // Null storageKey is a state, not a fault: a deployment with no hosted
    // store keeps the segments and skips the body. 404 says "there is no file
    // here" rather than implying the read failed.
    const ref = storedRefFromRow(transcript, tenantId);
    if (!ref) {
      return NextResponse.json(
        { error: "This transcript has no stored text body" },
        { status: 404 }
      );
    }

    let buffer: Buffer;
    try {
      buffer = await getFileBuffer(ref, tenantId);
    } catch (err) {
      console.error(`${TAG} failed to read transcript ${transcript.id}:`, err);
      return NextResponse.json({ error: "Failed to retrieve transcript" }, { status: 502 });
    }

    const fileName = `transcript-${meeting.date}-${transcript.id}.txt`;
    // Copied into a plain Uint8Array: a Node Buffer's backing store is typed
    // ArrayBufferLike, which is not a BodyInit.
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        // Verbatim closed-session-adjacent material: never shared caches.
        "Cache-Control": "private, no-store",
      },
    });
  }

  if (format === "lines") {
    const segments = transcriptSegmentsFromRow(transcript.segments);
    const sliced =
      fromMs === null && toMs === null
        ? segments
        : segmentsBetween(segments, fromMs ?? 0, toMs ?? Number.MAX_SAFE_INTEGER);
    const lines = groupTranscriptLines(sliced);
    if (lines.length > MAX_LINES) {
      return NextResponse.json(
        { error: "That range is too long to show at once — ask for a narrower one" },
        { status: 413 }
      );
    }
    // The run that PRODUCED the transcript holds the source URL — for a
    // re-run on a stored transcript that is an earlier job than the one the
    // drawer is showing.
    const sourceJob = transcript.jobId
      ? await db.query.jobs.findFirst({
          where: and(eq(jobs.id, transcript.jobId), eq(jobs.meetingId, id)),
          columns: { payload: true },
        })
      : null;
    const youtubeUrl = youtubeUrlFromPayload(sourceJob?.payload);
    return NextResponse.json(
      {
        transcript: {
          id: transcript.id,
          source: transcript.source,
          durationSeconds: transcript.durationSeconds,
          // A transcript with no timestamps has nothing to slice by.
          timed: segments.length > 0,
        },
        lines,
        youtubeUrl,
        playback: playbackFor(transcript, youtubeUrl, await featureEnabled("minutesYoutubePlaybackEnabled")),
        // Set by the dialog's sync; see /transcript/sync.
        videoOffsetMs: transcript.videoOffsetMs,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  }

  if (format === "meta") {
    return NextResponse.json({
      transcript: {
        id: transcript.id,
        source: transcript.source,
        durationSeconds: transcript.durationSeconds,
        textChars: transcript.textChars,
        createdAt: transcript.createdAt,
      },
    });
  }

  return NextResponse.json({
    transcript: {
      id: transcript.id,
      meetingId: transcript.meetingId,
      jobId: transcript.jobId,
      source: transcript.source,
      durationSeconds: transcript.durationSeconds,
      textChars: transcript.textChars,
      // What `?format=text` will answer with, without making the caller ask.
      hasTextBody: Boolean(transcript.storageKey),
      createdAt: transcript.createdAt,
      segments: transcriptSegmentsFromRow(transcript.segments),
    },
  });
}
