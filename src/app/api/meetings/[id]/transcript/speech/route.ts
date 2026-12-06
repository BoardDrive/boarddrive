/**
 * POST /api/meetings/[id]/transcript/speech
 *
 * Reads transcript lines aloud for the Minute Maker's Transcript dialog, when
 * the run has no recording to play: a transcript-file upload, or an uploaded
 * recording past its 90 days. The district chose a cloud voice for this, so
 * the line text goes to the platform's text-to-speech vendor — the same one
 * the podcast uses (Google Cloud TTS, or the AI Gateway with its
 * zero-retention flags when `aiModelTts` is set).
 *
 * Body: { transcriptId, from, to, lineStartMs: number[] } — the dialog's
 * current range and up to MAX_LINES lines from it, named by start time. The
 * lines are rebuilt here from the stored transcript with the same grouping
 * the dialog was shown, so a caller can only have the transcript read back,
 * never arbitrary text.
 *
 * Answers { clips: [{ startMs, audio }] }, audio being base64 MP3, one per
 * line so the dialog can highlight each as it plays.
 *
 * Gates: SUPERUSER (the transcript's own floor — it is verbatim, closed
 * session included), the Minute Maker capability, the master AI switch, and
 * one unit of the daily AI allowance per request. Every request that reaches
 * the vendor writes a disclosure row.
 */
import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { meetingTranscripts } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getTenantId } from "@/lib/tenant";
import { requireRole } from "@/lib/api-auth";
import { requireFeature } from "@/lib/features-server";
import { requireAiQuota } from "@/lib/ai-quota";
import { isAiEnabled } from "@/lib/ai-settings";
import { recordDisclosure } from "@/lib/disclosure-log";
import { missingTenantResponse } from "@/lib/storage/tenant";
import { groupTranscriptLines, segmentsBetween, speakableText } from "@/lib/minutes-source-window";
import { synthesizeTranscriptLine, transcriptSegmentsFromRow, transcriptSpeechDispatch } from "@/ee";

const TAG = "[/api/meetings/[id]/transcript/speech]";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lines per request: enough to stay ahead of playback, small enough to answer quickly. */
const MAX_LINES = 6;

function isMs(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value < 1e9;
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireRole("SUPERUSER");
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const gate = await requireFeature("showGenerateNarrative", { meetingId: id });
  if (gate) return gate;

  const body = (await request.json().catch(() => null)) as {
    transcriptId?: unknown;
    from?: unknown;
    to?: unknown;
    lineStartMs?: unknown;
  } | null;
  const transcriptId = body?.transcriptId;
  const { from, to, lineStartMs } = body ?? {};
  if (
    !UUID_RE.test(id) ||
    typeof transcriptId !== "string" ||
    !UUID_RE.test(transcriptId) ||
    !isMs(from) ||
    !isMs(to) ||
    to <= from ||
    !Array.isArray(lineStartMs) ||
    lineStartMs.length === 0 ||
    lineStartMs.length > MAX_LINES ||
    !lineStartMs.every(isMs)
  ) {
    return NextResponse.json(
      { error: `Send transcriptId, from < to (ms) and 1–${MAX_LINES} lineStartMs values` },
      { status: 400 }
    );
  }

  const tenantId = await getTenantId();
  if (!tenantId) return missingTenantResponse();
  if (!(await isAiEnabled(tenantId))) {
    return NextResponse.json({ error: "AI features are switched off for this district" }, { status: 403 });
  }
  const db = await getTenantDb();

  const [row] = await db
    .select({ segments: meetingTranscripts.segments })
    .from(meetingTranscripts)
    .where(and(eq(meetingTranscripts.id, transcriptId), eq(meetingTranscripts.meetingId, id)));
  if (!row) return NextResponse.json({ error: "Transcript not found" }, { status: 404 });

  // The same lines the dialog was shown for this range.
  const lines = groupTranscriptLines(segmentsBetween(transcriptSegmentsFromRow(row.segments), from, to));
  const wanted = new Set(lineStartMs);
  const picked = lines.filter((line) => wanted.has(line.startMs));
  if (picked.length === 0) {
    return NextResponse.json({ error: "Those lines are not in this range" }, { status: 400 });
  }
  // What the voice actually says: no ">>" speaker marks or "[Music]" cues. A
  // line that is nothing but those gets no clip, and the player skips it.
  const spoken = picked
    .map((line) => ({ startMs: line.startMs, text: speakableText(line.text) }))
    .filter((line) => line.text.length > 0);
  if (spoken.length === 0) {
    return NextResponse.json({ clips: [] }, { headers: { "Cache-Control": "private, no-store" } });
  }

  // After every free check, so a refused request costs the district nothing.
  const quota = await requireAiQuota();
  if (quota) return quota;

  const dispatch = await transcriptSpeechDispatch();
  // Before the send: a disclosure is irreversible, so the row exists even if
  // synthesis fails partway.
  await recordDisclosure({
    meetingId: id,
    event: "ai_sent",
    aiConsent: true,
    actorUserId: auth.user.id,
    actorLabel: auth.user.email ?? null,
    provider: dispatch.provider,
    model: dispatch.model,
    detail:
      `Minute Maker transcript read aloud: ${spoken.length} line(s), ` +
      `${spoken.reduce((n, l) => n + l.text.length, 0)} chars of the verbatim transcript ` +
      `(may include closed session) — transcript ${transcriptId}`,
  });

  try {
    const clips = await Promise.all(
      spoken.map(async (line) => ({
        startMs: line.startMs,
        audio: (await synthesizeTranscriptLine(line.text, tenantId)).toString("base64"),
      }))
    );
    return NextResponse.json({ clips }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    console.error(`${TAG} synthesis failed for transcript ${transcriptId}:`, err);
    return NextResponse.json({ error: "The voice could not read this part of the transcript" }, { status: 502 });
  }
}
