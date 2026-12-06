/**
 * Persistence for the verbatim transcript behind an AI Minute Maker run.
 *
 * Until this existed the transcript was produced, handed to the LLM, attached
 * to one email, and dropped — nothing in the database or in storage held it.
 * That made the transcript the one input to the official record with no copy
 * anywhere, and made regenerating a single section of minutes mean paying for
 * transcription again.
 *
 * The split (segments in the row, text body in hosted storage) and the
 * one-row-per-job rule are argued in the `meetingTranscripts` comment in
 * src/lib/db/schema.ts. This module is where that shape is written and read.
 */
import { and, eq, type InferSelectModel } from "drizzle-orm";
import { meetingTranscripts } from "@/lib/db/schema";
import { getTenantDb } from "@/lib/db/tenant-db";
import { getFileBuffer, putHostedFile, storedRefFromRow } from "@/lib/storage/files";
import { incomingTranscriptPath } from "@/lib/storage/paths";
import { tenantHostedStorageAvailable } from "@/lib/storage/tenant-store";
import { DEFAULT_STORAGE_PROVIDER, HostedStorageUnavailableError } from "@/lib/storage/types";
import type { TranscriptResult, TranscriptSegment } from "@/ee/ai/minutes-shared";
import type { MinuteInput } from "./pipeline";

export type MeetingTranscriptRow = InferSelectModel<typeof meetingTranscripts>;

/** Mirrors `MinuteInput["kind"]` and the `transcript_source` pg enum. */
export type TranscriptSource = MeetingTranscriptRow["source"];

/** utf-8 because a transcript carries names, and names carry accents. */
export const TRANSCRIPT_CONTENT_TYPE = "text/plain; charset=utf-8";

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Keep the segments that can actually be sliced by time, and drop the rest.
 *
 * Timestamps are stored exactly as the provider reported them — not rounded,
 * not re-based. They are the key the segmented pipeline will slice on, so a
 * "tidy up" here would move the boundary between two agenda sections. A
 * segment missing a usable `start`/`end` is unsliceable and is dropped rather
 * than defaulted to 0, which would silently pile it onto the meeting's first
 * section.
 */
export function normalizeTranscriptSegments(
  segments: readonly TranscriptSegment[] | null | undefined
): TranscriptSegment[] {
  if (!Array.isArray(segments)) return [];
  const kept: TranscriptSegment[] = [];
  for (const segment of segments) {
    if (!segment || typeof segment !== "object") continue;
    const { start, end, text, speaker } = segment as Partial<TranscriptSegment>;
    if (!isFiniteNumber(start) || !isFiniteNumber(end)) continue;
    if (typeof text !== "string" || !text.trim()) continue;
    const normalized: TranscriptSegment = { start, end, text };
    if (typeof speaker === "string" && speaker.trim()) normalized.speaker = speaker;
    kept.push(normalized);
  }
  return kept;
}

/**
 * Read `meeting_transcripts.segments` back into `TranscriptSegment[]`.
 *
 * The column is jsonb, so the driver hands back parsed values already; the
 * string branch is for a row written by something that stored JSON text. Same
 * normalizer as the write path, so a row that predates a shape change reads
 * back as the current shape instead of leaking whatever was stored.
 */
export function transcriptSegmentsFromRow(value: unknown): TranscriptSegment[] {
  let parsed: unknown = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value);
    } catch {
      return [];
    }
  }
  return normalizeTranscriptSegments(parsed as TranscriptSegment[] | null | undefined);
}

/**
 * How long the recording ran.
 *
 * Prefer what the provider reported. Falling back to the last segment's end is
 * an approximation — it stops at the last words spoken, not at the end of the
 * file — but for slicing purposes that is the only part of the recording with
 * anything in it.
 */
export function resolveDurationSeconds(transcript: TranscriptResult): number | null {
  if (isFiniteNumber(transcript.durationSeconds)) return Math.round(transcript.durationSeconds);
  const segments = normalizeTranscriptSegments(transcript.segments);
  const last = segments[segments.length - 1];
  return last ? Math.round(last.end) : null;
}

/** How long an uploaded recording is kept for playback — the district's
 *  chosen retention, counted from upload, whatever the minutes' status. */
export const AUDIO_RETENTION_DAYS = 90;
const AUDIO_RETENTION_MS = AUDIO_RETENTION_DAYS * 24 * 60 * 60 * 1000;

/** Where a run's recording lives, for the Transcript dialog's player. */
export interface TranscriptAudioRef {
  /** An uploaded file in this district's bucket — kept until it expires. */
  storageKey?: string;
  /** A file in the district's own Drive — referenced, never copied. */
  driveFileId?: string;
  mimeType?: string;
}

/**
 * The recording behind a pipeline input, or null when there is none to play
 * back (YouTube plays from YouTube; a transcript file has no audio; a re-run
 * on a stored transcript keeps the row it already has).
 */
export function audioRefForInput(input: MinuteInput): TranscriptAudioRef | null {
  if (input.kind === "audio-hosted") return { storageKey: input.storageKey, mimeType: input.mimeType };
  if (input.kind === "audio-drive") return { driveFileId: input.driveFileId, mimeType: input.mimeType };
  return null;
}

/** The row values for an audio ref. Exported for its test. */
export function audioColumns(audio: TranscriptAudioRef | null | undefined, now: Date) {
  return {
    audioStorageKey: audio?.storageKey ?? null,
    audioDriveFileId: audio?.driveFileId ?? null,
    audioMimeType: audio?.mimeType?.slice(0, 128) ?? null,
    // Only an uploaded copy expires; a Drive file follows the district's
    // own Drive retention.
    audioExpiresAt: audio?.storageKey ? new Date(now.getTime() + AUDIO_RETENTION_MS) : null,
  };
}

export interface PersistMeetingTranscriptArgs {
  /** Explicit: the pipeline runs past the request via after(), so there is no
   *  ambient tenant context for getTenantDb() to read. */
  tenantId: string;
  meetingId: string;
  jobId: string;
  source: TranscriptSource;
  transcript: TranscriptResult;
  /** The recording, when the run had one (see `audioRefForInput`). */
  audio?: TranscriptAudioRef | null;
}

export interface PersistedMeetingTranscript {
  id: string;
  storageKey: string | null;
  segmentCount: number;
  textChars: number;
}

/**
 * Write one run's transcript: body to hosted storage, everything else to the row.
 *
 * Bytes first, row second. The reverse order would leave a row pointing at a
 * key that does not exist — unreadable and indistinguishable from a deleted
 * object — where this order leaves at worst an unclaimed object that the
 * orphan sweep collects a day later.
 *
 * A district with no hosted storage (a Neon region without object storage)
 * still gets a row: the segments and the provenance are the part the segmented
 * pipeline needs, and a district that cannot archive the body is better served
 * by a transcript it can slice than by no record of the run at all.
 */
export async function persistMeetingTranscript(
  args: PersistMeetingTranscriptArgs
): Promise<PersistedMeetingTranscript> {
  const { tenantId, meetingId, jobId, source, transcript } = args;
  const db = await getTenantDb(tenantId);

  const segments = normalizeTranscriptSegments(transcript.segments);
  const text = typeof transcript.text === "string" ? transcript.text : "";

  let storageKey: string | null = null;
  let storageProvider: string | null = null;
  if (text.length > 0) {
    if (await tenantHostedStorageAvailable(tenantId)) {
      const put = await putHostedFile({
        tenantId,
        key: incomingTranscriptPath({ tenantId, meetingId, jobId }),
        buffer: Buffer.from(text, "utf8"),
        contentType: TRANSCRIPT_CONTENT_TYPE,
      });
      storageKey = put.key;
      storageProvider = DEFAULT_STORAGE_PROVIDER;
    } else {
      console.warn(
        `[minutes-pipeline] No hosted storage for this district — job ${jobId} stored ` +
          `${segments.length} transcript segment(s) with no text body`
      );
    }
  }

  const [row] = await db
    .insert(meetingTranscripts)
    .values({
      meetingId,
      jobId,
      source,
      durationSeconds: resolveDurationSeconds(transcript),
      segments,
      textChars: text.length,
      storageKey,
      storageProvider,
      ...audioColumns(args.audio, new Date()),
    })
    // One row per job. A second write for the same job — a durable step
    // retried after its insert landed — keeps the first row rather than
    // throwing on `meeting_transcripts_job_idx`. The body key is derived
    // from the job id, so the upload above rewrote the same object.
    .onConflictDoNothing({ target: meetingTranscripts.jobId })
    .returning({ id: meetingTranscripts.id });

  if (!row) {
    const existing = await storedTranscriptForJob(tenantId, jobId);
    if (!existing) throw new Error(`Transcript insert for job ${jobId} conflicted but no row was found`);
    return existing;
  }
  return { id: row.id, storageKey, segmentCount: segments.length, textChars: text.length };
}

/** The transcript already stored for a job, or null. */
export async function storedTranscriptForJob(
  tenantId: string,
  jobId: string
): Promise<PersistedMeetingTranscript | null> {
  const db = await getTenantDb(tenantId);
  const [row] = await db
    .select({
      id: meetingTranscripts.id,
      storageKey: meetingTranscripts.storageKey,
      segments: meetingTranscripts.segments,
      textChars: meetingTranscripts.textChars,
    })
    .from(meetingTranscripts)
    .where(eq(meetingTranscripts.jobId, jobId));
  if (!row) return null;
  return {
    id: row.id,
    storageKey: row.storageKey,
    segmentCount: transcriptSegmentsFromRow(row.segments).length,
    textChars: row.textChars,
  };
}

/**
 * A stored transcript read back as a pipeline input — the "Previous
 * transcript" source on a re-run, which skips paying for transcription again.
 *
 * Scoped by meeting as well as id: the route picks the row, but a transcript
 * is every word the room said, and it must never feed another meeting's
 * minutes. The body comes from hosted storage when one was archived, else it
 * is rebuilt from the segments (a district with no hosted storage keeps only
 * those, and a body left on a backend district files no longer use is treated
 * the same way).
 */
export async function loadStoredTranscript(
  tenantId: string,
  meetingId: string,
  transcriptId: string
): Promise<TranscriptResult> {
  const db = await getTenantDb(tenantId);
  const [row] = await db
    .select()
    .from(meetingTranscripts)
    .where(and(eq(meetingTranscripts.id, transcriptId), eq(meetingTranscripts.meetingId, meetingId)));
  if (!row) throw new Error(`Stored transcript ${transcriptId} not found for this meeting`);

  const segments = transcriptSegmentsFromRow(row.segments);
  const ref = storedRefFromRow(row, tenantId);
  const fromSegments = () => segments.map((s) => s.text).join(" ");
  let text: string;
  try {
    text = ref ? (await getFileBuffer(ref, tenantId)).toString("utf8") : fromSegments();
  } catch (err) {
    if (!(err instanceof HostedStorageUnavailableError)) throw err;
    text = fromSegments();
  }
  return {
    text,
    ...(segments.length ? { segments } : {}),
    ...(row.durationSeconds != null ? { durationSeconds: row.durationSeconds } : {}),
  };
}
