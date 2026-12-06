/**
 * Where in the recording an AI minutes block came from, and the pure helpers
 * the Minute Maker drawer and the transcript route share to show it.
 *
 * A segmented run aligns the agenda to the transcript before writing
 * (src/ee/minutes/segmentation.ts) and writes each item from its own slice.
 * Those slices used to be thrown away when the run ended; they are now kept on
 * each stored item (`SegmentedStoredItem.sourceWindow`), so the secretary can
 * read — and, for a YouTube recording, play — the part of the meeting an
 * item's minutes were written from.
 *
 * Client-safe: no server imports. The window is a *pointer into a transcript
 * the district already holds*, not transcript text, so carrying it on the
 * ai-notes response discloses nothing the drawer did not already show.
 */

/**
 * How closely the window fits the block it is attached to.
 *
 *   own        the alignment placed this entry itself — an item in its own
 *              window, or a section's own block in the section's window
 *   section    the item was not placed, so it was written from its whole
 *              section's window
 *   neighbour  the section was not placed either; its business was read out
 *              of the nearest placed section's window
 *
 * Shown to the secretary so a wide window reads as "somewhere in here", not as
 * a boundary she should trust to the second.
 */
export type SourceWindowPrecision = "own" | "section" | "neighbour";

export interface SourceWindow {
  startMs: number;
  endMs: number;
  precision: SourceWindowPrecision;
  /**
   * Where the AI placed the entry, inside the window. The window opens well
   * before it (60s for an item, 90s for a section) because that is what the
   * minutes model reads; the player starts much nearer, see `listenWindow`.
   */
  anchorMs?: number;
}

const SOURCE_WINDOW_PRECISIONS: readonly SourceWindowPrecision[] = ["own", "section", "neighbour"];

/** A window read back from stored JSON, or null when it is not a usable one. */
export function parseSourceWindow(value: unknown): SourceWindow | null {
  if (!value || typeof value !== "object") return null;
  const { startMs, endMs, precision } = value as Partial<SourceWindow>;
  if (typeof startMs !== "number" || !Number.isFinite(startMs) || startMs < 0) return null;
  if (typeof endMs !== "number" || !Number.isFinite(endMs) || endMs <= startMs) return null;
  if (!SOURCE_WINDOW_PRECISIONS.includes(precision as SourceWindowPrecision)) return null;
  const { anchorMs } = value as Partial<SourceWindow>;
  const window: SourceWindow = { startMs, endMs, precision: precision as SourceWindowPrecision };
  if (typeof anchorMs === "number" && Number.isFinite(anchorMs) && anchorMs >= startMs && anchorMs <= endMs) {
    window.anchorMs = anchorMs;
  }
  return window;
}

/** How far before the AI's placement the player's span opens. */
export const LISTEN_LEAD_IN_MS = 10_000;

/**
 * The span the player uses for an entry: from 10 seconds before where the AI
 * placed it to the window's end. The minutes model reads a full minute (or
 * more) of lead-in, because discussion often starts before the chair names
 * the item, but a person listening wants to land near the item itself.
 * Without a placement, the window as it is.
 */
export function listenWindow(window: SourceWindow): SourceWindow {
  if (window.anchorMs === undefined) return window;
  return { ...window, startMs: Math.max(window.startMs, window.anchorMs - LISTEN_LEAD_IN_MS) };
}

/** "41:12", or "1:41:12" once the meeting passes an hour. Floors to the second. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

export function formatClockRange(window: Pick<SourceWindow, "startMs" | "endMs">): string {
  return `${formatClock(window.startMs)}–${formatClock(window.endMs)}`;
}

/**
 * The same YouTube video, opened at `ms`. Only youtube.com / youtu.be links
 * are accepted (the generate route stores nothing else); anything else is
 * null, so a stored value can never become a link to another host.
 */
export function youtubeAtTime(url: string, ms: number): string | null {
  const videoId = youtubeVideoId(url);
  if (!videoId) return null;
  return `https://www.youtube.com/watch?v=${videoId}&t=${Math.max(0, Math.floor(ms / 1000))}s`;
}

/** The video id of a youtube.com / youtu.be URL, or null for anything else. */
export function youtubeVideoId(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
  const host = parsed.hostname.replace(/^(www\.|m\.)/, "");
  let videoId: string | null = null;
  if (host === "youtu.be") videoId = parsed.pathname.slice(1).split("/")[0] || null;
  else if (host === "youtube.com") {
    videoId =
      parsed.searchParams.get("v") ??
      parsed.pathname.match(/^\/(?:live|shorts|embed)\/([^/]+)/)?.[1] ??
      null;
  }
  if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) return null;
  return videoId;
}

/**
 * How the Transcript dialog can play a run back.
 *
 *   audio    the uploaded or Drive recording, streamed from the app
 *   youtube  the video itself, embedded
 *   speech   no recording to play (a transcript file, an upload past its
 *            90 days, or a YouTube run in a district without the video
 *            playback beta): the lines are read aloud by a text-to-speech
 *            voice
 */
export type TranscriptPlayback =
  | { kind: "audio" }
  | { kind: "youtube"; videoId: string }
  | { kind: "speech"; reason: "no-recording" | "recording-expired" | "youtube-not-enabled" };

// ── Transcript lines ─────────────────────────────────────────────────

export interface TimedSegment {
  /** Seconds, as the provider reported them. */
  start: number;
  end: number;
  text: string;
  speaker?: string;
}

export interface TranscriptLine {
  startMs: number;
  endMs: number;
  speaker?: string;
  text: string;
}

/** A line closes at a sentence end once it is at least this long… */
const LINE_MIN_MS = 8_000;
/** …and regardless of punctuation once it reaches this. */
const LINE_MAX_MS = 25_000;
/** A pause this long starts a new line. */
const LINE_GAP_MS = 2_500;

/**
 * Merge segments into lines a person can read and click.
 *
 * Deepgram reports one segment per WORD, so a two-hour meeting is ~20,000
 * segments: unreadable as a list and needlessly heavy on the wire. Captions
 * and VTT cues arrive already grouped, and pass through mostly as they are. A
 * line breaks on a speaker change, a pause, a sentence end once it has some
 * length, or a hard cap — so every line still starts at a real timestamp the
 * provider reported, which is what makes "play from here" honest.
 */
export function groupTranscriptLines(segments: readonly TimedSegment[]): TranscriptLine[] {
  const lines: TranscriptLine[] = [];
  let current: TranscriptLine | null = null;
  for (const seg of segments) {
    const text = seg.text.trim();
    if (!text) continue;
    const startMs = Math.round(seg.start * 1000);
    const endMs = Math.round(seg.end * 1000);
    if (current) {
      const speakerChanged = (seg.speaker ?? undefined) !== current.speaker;
      const paused = startMs - current.endMs >= LINE_GAP_MS;
      const long = startMs - current.startMs >= LINE_MAX_MS;
      const sentenceDone = /[.?!]["')\]]?$/.test(current.text) && current.endMs - current.startMs >= LINE_MIN_MS;
      if (speakerChanged || paused || long || sentenceDone) {
        lines.push(current);
        current = null;
      }
    }
    if (!current) {
      current = { startMs, endMs, text };
      if (seg.speaker) current.speaker = seg.speaker;
    } else {
      current.text += ` ${text}`;
      current.endMs = Math.max(current.endMs, endMs);
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Segments overlapping [fromMs, toMs) — the same overlap rule the pipeline
 *  slices item windows with (`segmentsInWindow`), so the reader sees what the
 *  model read. */
export function segmentsBetween<T extends TimedSegment>(
  segments: readonly T[],
  fromMs: number,
  toMs: number,
): T[] {
  return segments.filter((s) => s.end * 1000 > fromMs && s.start * 1000 < toMs);
}

/** The widest video offset the sync will store — a recording that opens on
 *  more than three hours of nothing is a wrong click, not a waiting screen. */
export const MAX_VIDEO_OFFSET_MS = 3 * 60 * 60 * 1000;

/**
 * The video offset implied by hearing `line` start at `videoMs` of the video:
 * video time = transcript time + offset. Rounded to the whole millisecond the
 * column stores; null when the result would be out of bounds.
 */
export function videoOffsetFor(lineStartMs: number, videoMs: number): number | null {
  const offset = Math.round(videoMs - lineStartMs);
  return Math.abs(offset) > MAX_VIDEO_OFFSET_MS ? null : offset;
}

/** "+3:12" / "−0:08", for telling the secretary how far a sync moved things. */
export function formatOffset(offsetMs: number): string {
  return `${offsetMs < 0 ? "−" : "+"}${formatClock(Math.abs(offsetMs))}`;
}

/** How far ahead of a line's start a player may report and still be "on" it
 *  (YouTube reports a few hundred ms late or early). */
const ACTIVE_LEAD_MS = 150;
/** Past a line's end by more than this is a pause, not that line. */
const ACTIVE_TRAIL_MS = 4_000;

/**
 * The line to highlight for a player position, by its start — or null.
 *
 * A recording's position lands anywhere, so it highlights the last line that
 * has started, until a long gap. Read-aloud reports the exact line it is
 * reading (`exact`). Lines are in time order, as `groupTranscriptLines`
 * builds them.
 */
export function activeLineStart(
  lines: readonly TranscriptLine[],
  positionMs: number | null,
  exact = false,
): number | null {
  if (positionMs === null || lines.length === 0) return null;
  if (exact) return lines.some((l) => l.startMs === positionMs) ? positionMs : null;
  let found: TranscriptLine | null = null;
  for (const line of lines) {
    if (line.startMs <= positionMs + ACTIVE_LEAD_MS) found = line;
    else break;
  }
  if (!found || positionMs > found.endMs + ACTIVE_TRAIL_MS) return null;
  return found.startMs;
}

/**
 * A transcript line as it should be SPOKEN by the read-aloud voice, or "" when
 * nothing in it should be read.
 *
 * YouTube's auto-generated captions mark each change of speaker with ">>"
 * (sometimes "<<", sometimes still HTML-escaped as "&gt;&gt;"), and the voice
 * read every one as "greater than". They also carry bracketed sound cues —
 * "[Music]", "[Applause]", "[ __ ]" for a bleeped word — which would be read as
 * words. Only what is spoken aloud by the voice changes; the transcript shown
 * on screen keeps them.
 */
export function speakableText(text: string): string {
  return text
    .replace(/&gt;|&lt;/gi, (m) => (m.toLowerCase() === "&gt;" ? ">" : "<"))
    .replace(/[<>]{2,}/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Where playback for an entry should begin: the first line spoken inside its
 * window, or the window's start when nothing in it is transcribed.
 *
 * A window opens a minute before the AI's boundary on purpose (discussion
 * often starts before the chair names the item), and in a recording that sat
 * silent before the meeting began, that minute is silence. Starting the
 * player there read as "out of sync" — the clock said 11:30 while the first
 * words in the transcript were at 12:37.
 */
export function entryStartMs(
  lines: readonly TranscriptLine[],
  window: Pick<SourceWindow, "startMs" | "endMs">,
): number {
  const first = lines.find((l) => l.startMs >= window.startMs && l.startMs < window.endMs);
  return first ? first.startMs : window.startMs;
}
