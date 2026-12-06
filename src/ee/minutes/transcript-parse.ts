/**
 * Recover the timing an uploaded transcript file already carries.
 *
 * The upload dialog accepts .vtt, .srt and .txt, and every one of them used to
 * reach the pipeline as raw text with no segments. That threw away real
 * timestamps: Vimeo's caption export is WebVTT, Zoom and Teams export VTT,
 * and Otter-style .txt exports write a time beside each speaker. With no
 * segments the segmented run cannot align the agenda and falls back to one
 * version per item (`no-timestamps` in segmentation.ts), and the single-pass
 * prompt is told the transcript has no timestamps while the text is full of
 * them.
 *
 * Pure: text in, segments out, no I/O. Returns null whenever it cannot vouch
 * for the timing, and the caller keeps the raw text exactly as before — an
 * unrecognised file is never worse off than it was.
 */
import type { TranscriptResult, TranscriptSegment } from "@/ee/ai/minutes-shared";

/** `HH:MM:SS(.mmm)` or `MM:SS(.mmm)`, comma or dot before the fraction. */
const CLOCK = String.raw`(?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d{1,3})?`;
const CUE_TIMING = new RegExp(`^\\s*(${CLOCK})\\s*-->\\s*(${CLOCK})`);

/** Fewer timed blocks than this is not a timed transcript, it is prose that
 *  happens to mention a time. */
const MIN_INLINE_STAMPS = 3;
/** Share of inline stamps allowed to run backwards before the "times" are
 *  judged not to be a timeline (a document quoting times, say). */
const MAX_BACKWARDS_SHARE = 0.1;

export function clockToSeconds(clock: string): number | null {
  const parts = clock.trim().replace(",", ".").split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  const [h, m, s] = nums.length === 3 ? nums : [0, nums[0], nums[1]];
  if (s >= 60 || (nums.length === 3 && m >= 60)) return null;
  return h * 3600 + m * 60 + s;
}

/** Inline VTT markup out, `<v Name>` voice kept as the speaker. */
function cleanCueText(lines: string[]): { text: string; speaker?: string } {
  let speaker: string | undefined;
  const text = lines
    .join(" ")
    .replace(/<v(?:\.[^\s>]*)?\s+([^>]+)>/g, (_, name: string) => {
      speaker ??= name.trim();
      return "";
    })
    .replace(/<[^>]*>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return { text, speaker };
}

/** WebVTT and SRT share a shape: blocks separated by blank lines, each with a
 *  `start --> end` line. Cue ids, the WEBVTT header and NOTE/STYLE/REGION
 *  blocks have no timing line and are skipped. */
function parseCueFile(raw: string): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  for (const block of raw.replace(/\r\n?/g, "\n").split(/\n\s*\n/)) {
    const lines = block.split("\n");
    const timingAt = lines.findIndex((line) => CUE_TIMING.test(line));
    if (timingAt < 0) continue;
    const match = lines[timingAt].match(CUE_TIMING);
    const start = match ? clockToSeconds(match[1]) : null;
    const end = match ? clockToSeconds(match[2]) : null;
    if (start === null || end === null) continue;
    const { text, speaker } = cleanCueText(lines.slice(timingAt + 1));
    if (!text) continue;
    // Rolling captions repeat the previous cue's text; one copy is the record.
    const previous = segments[segments.length - 1];
    if (previous && previous.text === text) {
      previous.end = Math.max(previous.end, end);
      continue;
    }
    segments.push({ start, end: Math.max(start, end), text, ...(speaker ? { speaker } : {}) });
  }
  return segments;
}

/**
 * A line that opens a timed block in a plain-text export:
 *   [00:12:30] text            (00:12:30) text          00:12:30 text
 *   [00:12:30] Speaker: text   Speaker 1  0:03          Jane Smith 00:12:30
 * The time must start the line, or end a short line (a speaker label), so a
 * sentence that merely mentions "7:30" is not taken for a stamp.
 */
const LEADING_STAMP = new RegExp(`^\\s*[\\[(]?(${CLOCK})[\\])]?\\s*[-–:]?\\s*(.*)$`);
const TRAILING_STAMP = new RegExp(`^\\s*([^\\d\\s][^:]{0,40}?)\\s+[\\[(]?(${CLOCK})[\\])]?\\s*$`);

function parseInlineStamps(raw: string): TranscriptSegment[] | null {
  const blocks: Array<{ start: number; speaker?: string; lines: string[] }> = [];
  for (const line of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const leading = line.match(LEADING_STAMP);
    const trailing = leading ? null : line.match(TRAILING_STAMP);
    const clock = leading?.[1] ?? trailing?.[2];
    const start = clock ? clockToSeconds(clock) : null;
    if (start !== null) {
      let speaker = trailing?.[1]?.trim();
      const rest: string[] = [];
      if (leading?.[2]) {
        const said = leading[2].match(/^([A-Z][\w .'-]{0,40}?):\s+(.*)$/);
        if (said) {
          speaker = said[1].trim();
          rest.push(said[2]);
        } else {
          rest.push(leading[2]);
        }
      }
      blocks.push({ start, ...(speaker ? { speaker } : {}), lines: rest });
    } else if (blocks.length) {
      blocks[blocks.length - 1].lines.push(line);
    }
  }
  if (blocks.length < MIN_INLINE_STAMPS) return null;
  let backwards = 0;
  for (let i = 1; i < blocks.length; i++) if (blocks[i].start < blocks[i - 1].start) backwards++;
  if (backwards / (blocks.length - 1) > MAX_BACKWARDS_SHARE) return null;

  const segments: TranscriptSegment[] = [];
  blocks.forEach((block, i) => {
    const text = block.lines.join(" ").replace(/\s+/g, " ").trim();
    if (!text) return;
    const next = blocks[i + 1]?.start;
    segments.push({
      start: block.start,
      end: next !== undefined && next > block.start ? next : block.start,
      text,
      ...(block.speaker ? { speaker: block.speaker } : {}),
    });
  });
  return segments;
}

/**
 * Segments for an uploaded transcript, or null when the file carries no
 * timing this can trust. Cue files (VTT/SRT) are tried first — their timing
 * lines are unambiguous — then inline stamps.
 */
export function parseTimedTranscript(raw: string): TranscriptResult | null {
  const cues = parseCueFile(raw);
  const segments = cues.length >= 2 ? cues : parseInlineStamps(raw);
  if (!segments?.length) return null;
  const durationSeconds = Math.max(...segments.map((s) => s.end));
  if (!(durationSeconds > 0)) return null;
  return {
    text: segments.map((s) => s.text).join(" "),
    segments,
    durationSeconds: Math.round(durationSeconds),
  };
}
