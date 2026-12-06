import { describe, expect, it } from "vitest";
import { getTableName } from "drizzle-orm";
import { meetingTranscripts, transcriptSourceEnum } from "@/lib/db/schema";
import { HOSTED_KEY_SOURCES } from "@/lib/storage/hosted-key-columns";
import { incomingTranscriptPath } from "@/lib/storage/paths";
import type { TranscriptSegment } from "@/ee/ai/minutes-shared";
import type { MinuteInput } from "./pipeline";
import {
  AUDIO_RETENTION_DAYS,
  audioColumns,
  audioRefForInput,
  normalizeTranscriptSegments,
  resolveDurationSeconds,
  transcriptSegmentsFromRow,
  type TranscriptSource,
} from "./transcript-store";

/**
 * The stored transcript is what a future segmented pipeline slices to
 * regenerate one agenda section without paying for transcription again. Two
 * things have to hold for that to work, and both fail quietly rather than
 * loudly: the timestamps have to survive the round trip through jsonb exactly,
 * and the text body has to still be in storage when someone asks for it.
 */
describe("transcript segments round-trip", () => {
  const SEGMENTS: TranscriptSegment[] = [
    { start: 0, end: 4.25, text: "Call to order.", speaker: "President Vega" },
    { start: 4.25, end: 12.5, text: "Roll call of members." },
    { start: 3612.001, end: 3640.75, text: "Motion to adjourn.", speaker: "Member Ruiz" },
  ];

  it("preserves every timestamp through a JSON round trip", () => {
    // jsonb is the wire, so serialize/parse is the trip the row actually takes.
    const stored = JSON.parse(JSON.stringify(normalizeTranscriptSegments(SEGMENTS)));
    const read = transcriptSegmentsFromRow(stored);
    expect(read).toEqual(SEGMENTS);
    // Spelled out, because "equal" on a float is the assertion that matters
    // here: a rounded boundary moves words from one section into the next.
    expect(read.map((s) => [s.start, s.end])).toEqual([
      [0, 4.25],
      [4.25, 12.5],
      [3612.001, 3640.75],
    ]);
  });

  it("reads a row whose jsonb arrived as a string", () => {
    expect(transcriptSegmentsFromRow(JSON.stringify(SEGMENTS))).toEqual(SEGMENTS);
  });

  it("keeps speakers only when the provider gave one", () => {
    const read = transcriptSegmentsFromRow(normalizeTranscriptSegments(SEGMENTS));
    expect(read[0].speaker).toBe("President Vega");
    expect("speaker" in read[1]).toBe(false);
  });

  it("drops segments that cannot be sliced instead of defaulting them to zero", () => {
    const messy = [
      { start: 10, end: 20, text: "Kept." },
      { start: null, end: 20, text: "No start." },
      { start: 30, end: Number.NaN, text: "No end." },
      { start: 40, end: 50, text: "   " },
      null,
      "not a segment",
    ] as unknown as TranscriptSegment[];
    const read = normalizeTranscriptSegments(messy);
    expect(read).toEqual([{ start: 10, end: 20, text: "Kept." }]);
  });

  it("survives a row with no segments at all", () => {
    expect(transcriptSegmentsFromRow(null)).toEqual([]);
    expect(transcriptSegmentsFromRow("{oops")).toEqual([]);
    expect(normalizeTranscriptSegments(undefined)).toEqual([]);
  });

  it("takes the provider's duration, and the last segment's end when there is none", () => {
    expect(resolveDurationSeconds({ text: "x", durationSeconds: 7200.4 })).toBe(7200);
    expect(resolveDurationSeconds({ text: "x", segments: SEGMENTS })).toBe(3641);
    expect(resolveDurationSeconds({ text: "x" })).toBeNull();
  });
});

describe("stored transcript bodies are not swept", () => {
  /**
   * The body is written under `incoming/` before the row that claims it
   * exists, so the orphan sweep owns the window between the two. Left out of
   * HOSTED_KEY_SOURCES, the sweep would delete every district's stored
   * transcript 24 hours after it was written — rows intact, pointing at
   * nothing. hosted-key-columns.test.ts asserts the list against the schema;
   * this names the table, so the failure reads as what it is.
   */
  it("lists meeting_transcripts in HOSTED_KEY_SOURCES", () => {
    const covered = HOSTED_KEY_SOURCES.map(({ table }) => getTableName(table));
    expect(covered).toContain(getTableName(meetingTranscripts));
  });

  it("pairs the table with its own storage_key column", () => {
    const entry = HOSTED_KEY_SOURCES.find(
      ({ table }) => getTableName(table) === getTableName(meetingTranscripts)
    );
    expect(entry?.column.name).toBe("storage_key");
  });

  it("keys the object by job, so a re-run cannot overwrite the last one's body", () => {
    const shared = { tenantId: "tenant-1", meetingId: "meeting-1" };
    const first = incomingTranscriptPath({ ...shared, jobId: "job-1" });
    const second = incomingTranscriptPath({ ...shared, jobId: "job-2" });
    expect(first).not.toBe(second);
    expect(first).toBe("tenants/tenant-1/incoming/transcripts/meeting-1/job-1.txt");
  });
});

describe("transcript_source", () => {
  // Compile-time: every pipeline input kind has somewhere to be recorded. A
  // new MinuteInput variant fails `npm run build` here rather than throwing
  // "invalid input value for enum" at the end of a 10-minute run. `stored`
  // is the one exception: it re-reads a row that already exists, and never
  // writes another.
  const _exhaustive: Record<Exclude<MinuteInput["kind"], "stored">, TranscriptSource> = {
    youtube: "youtube",
    "audio-drive": "audio-drive",
    "audio-hosted": "audio-hosted",
    transcript: "transcript",
  };

  it("carries exactly the pipeline's input kinds", () => {
    expect([...transcriptSourceEnum.enumValues].sort()).toEqual(
      Object.keys(_exhaustive).sort()
    );
  });
});

describe("meeting audio kept for playback", () => {
  const now = new Date("2026-11-06T12:00:00Z");

  it("keeps an uploaded recording for the retention period", () => {
    const ref = audioRefForInput({ kind: "audio-hosted", storageKey: "tenants/t/incoming/minutes-audio/m/u/a.mp3", mimeType: "audio/mpeg" });
    const cols = audioColumns(ref, now);
    expect(cols.audioStorageKey).toBe("tenants/t/incoming/minutes-audio/m/u/a.mp3");
    expect(cols.audioMimeType).toBe("audio/mpeg");
    expect(cols.audioExpiresAt?.getTime()).toBe(now.getTime() + AUDIO_RETENTION_DAYS * 86_400_000);
    expect(AUDIO_RETENTION_DAYS).toBe(90);
  });

  it("references a Drive recording without an expiry — it is the district's own file", () => {
    const cols = audioColumns(audioRefForInput({ kind: "audio-drive", driveFileId: "abc" }), now);
    expect(cols).toEqual({ audioStorageKey: null, audioDriveFileId: "abc", audioMimeType: null, audioExpiresAt: null });
  });

  it.each<MinuteInput>([
    { kind: "youtube", url: "https://www.youtube.com/watch?v=x" },
    { kind: "transcript", text: "hello" },
    { kind: "stored", meetingId: "m", transcriptId: "t" },
  ])("keeps no audio for a $kind run", (input) => {
    expect(audioRefForInput(input)).toBeNull();
    expect(audioColumns(null, now).audioExpiresAt).toBeNull();
  });

  it("is claimed by the orphan sweep only while unexpired", () => {
    const entry = HOSTED_KEY_SOURCES.find(({ column }) => column === meetingTranscripts.audioStorageKey);
    expect(entry?.stillClaimed).toBeDefined();
  });
});
