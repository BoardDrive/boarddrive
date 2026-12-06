/**
 * Text chunking for policy indexing. Pure string/regex logic — no I/O.
 *
 * Break semantics: section headers and paragraph breaks are *semantic*
 * boundaries (no overlap needed — the next chunk starts a new provision). A
 * plain newline or sentence end is a *forced* boundary mid-provision, so the
 * next chunk re-includes `overlapTokens` of trailing context to avoid orphaned
 * references ("...as described above, the Board shall...").
 */

const SECTION_BREAK =
  /\n\s*(?:SECTION|Section|SUBSECTION|Subsection|Sec\.|ARTICLE|Article)\s+[\dIVXivx]+/g;
const PARA_BREAK = /\n\s*\n/g;

export const CHUNK_MAX_TOKENS = 400;
export const CHUNK_OVERLAP_TOKENS = 80;

export interface ChunkSpan {
  text: string;
  /** Offset of the chunk's first (post-trim) character in the source text. */
  start: number;
}

/** Last regex match whose relevant position falls within [start, end). */
function lastMatchPos(
  re: RegExp,
  text: string,
  start: number,
  end: number,
  use: "start" | "end"
): number | null {
  const scan = new RegExp(re.source, "g");
  scan.lastIndex = start;
  let m: RegExpExecArray | null;
  let pos: number | null = null;
  while ((m = scan.exec(text)) !== null) {
    if (m.index >= end) break;
    const p = use === "start" ? m.index : m.index + m[0].length;
    if (p <= end) pos = p;
    if (m.index === scan.lastIndex) scan.lastIndex++; // avoid zero-width loop
  }
  return pos;
}

/**
 * Returns [splitPos, isSemanticBoundary]. Preference: section > paragraph >
 * newline > sentence end > forced. A semantic boundary skips overlap.
 */
function findBreakPoint(text: string, start: number, end: number): [number, boolean] {
  const sec = lastMatchPos(SECTION_BREAK, text, start, end, "start");
  if (sec !== null && sec > start) return [sec, true];
  const para = lastMatchPos(PARA_BREAK, text, start, end, "end");
  if (para !== null && para > start) return [para, true];
  const nl = text.lastIndexOf("\n", end - 1);
  if (nl > start) return [nl + 1, false];
  const sent = text.lastIndexOf(". ", end - 1);
  if (sent > start) return [sent + 2, false];
  return [end, false];
}

/**
 * Split `text` into overlapping chunks, each carrying its start offset in the
 * source so the caller can map it back to a page number.
 *
 * Token counts are approximated at 4 characters per token — precise enough for
 * sizing chunks, and it keeps this module free of a tokenizer dependency.
 */
export function chunkTextWithOffsets(
  text: string,
  maxTokens = CHUNK_MAX_TOKENS,
  overlapTokens = CHUNK_OVERLAP_TOKENS
): ChunkSpan[] {
  const maxChars = maxTokens * 4;
  const overlapChars = overlapTokens * 4;
  const chunks: ChunkSpan[] = [];

  let pos = 0;
  while (pos < text.length) {
    const end = Math.min(pos + maxChars, text.length);
    let splitPos = end;
    let semantic = true;

    if (end < text.length) {
      [splitPos, semantic] = findBreakPoint(text, pos, end);
    }

    const raw = text.slice(pos, splitPos);
    const trimmed = raw.trim();
    if (trimmed) {
      // Offset of the first non-whitespace character, so page mapping is exact.
      chunks.push({ text: trimmed, start: pos + raw.indexOf(trimmed[0]) });
    }

    if (splitPos >= text.length) break;
    // Semantic boundaries start clean; forced ones rewind for context.
    const next = semantic ? splitPos : Math.max(splitPos - overlapChars, pos + 1);
    pos = next > pos ? next : pos + 1; // never stall
  }

  return chunks;
}
