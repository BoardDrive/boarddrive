import { rgb, PDFFont } from "pdf-lib";
import type { RecommendedActionType } from "@/lib/types";

// The add-item wizard pre-fills the recommended-action field with the
// boilerplate prefix "I move to ". If the author never wrote an actual motion,
// that bare prefix should not render as a recommended action. Treat a value
// that is only the boilerplate (optionally with trailing punctuation) as empty;
// otherwise return the trimmed text. Safe because a bare "I move to" with no
// motion body is never a complete recommended action.
export function stripBoilerplateMotion(s: string | null | undefined): string | undefined {
  if (!s) return undefined;
  const t = s.trim();
  if (!t) return undefined;
  if (/^i move to[\s.:;,-]*$/i.test(t)) return undefined;
  return t;
}


// WinAnsi (Windows-1252) only covers code points ≤ 0xFF with a few exceptions
// in 0x80–0x9F. Strip anything outside that range so pdf-lib never tries to
// encode an emoji or other Unicode character that would throw at render time.
// Common punctuation above 0xFF is normalized to ASCII equivalents first.
function sanitizeForPdf(text: string): string {
  return text
    .replace(/[‘’‚‛]/g, "'")   // smart single quotes
    .replace(/[“”„‟]/g, '"')   // smart double quotes
    .replace(/–/g, "-")                        // en dash
    .replace(/—/g, "--")                       // em dash
    .replace(/…/g, "...")                      // ellipsis
    .replace(/ /g, " ")                        // non-breaking space
    .replace(/[^\x00-\xFF]/g, "");                  // drop remaining non-WinAnsi
}

export function wrapText(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  text = sanitizeForPdf(text);
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(" ");
    let currentLine = "";
    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(testLine, fontSize) > maxWidth && currentLine) {
        lines.push(currentLine);
        currentLine = word;
      } else {
        currentLine = testLine;
      }
    }
    if (currentLine) lines.push(currentLine);
  }
  return lines;
}

// Convert rich-text HTML (as produced by the Tiptap editor) into plain text
// suitable for pdf-lib drawText. Block-level tags become newlines so
// paragraphs survive wrapText; all other markup is stripped; common HTML
// entities are decoded.
export function htmlToPlainText(html: string): string {
  let text = html;
  text = text.replace(/<script[\s\S]*?<\/script>/gi, "");
  text = text.replace(/<style[\s\S]*?<\/style>/gi, "");
  text = text.replace(/<br\s*\/?>/gi, "\n");
  text = text.replace(/<\/(p|div|h[1-6]|blockquote|tr)>/gi, "\n");
  // Preserve nested-list indentation. Tiptap stores nested bullets as nested
  // <ul>/<ol>; flatly replacing every <li> with "\u2022 " loses the depth, so
  // sub-bullets print at the same left margin as top-level ones. Walk the
  // list markup in document order tracking nesting depth, and prefix each
  // <li> with one indent unit per level above the first. The indent is
  // written with a sentinel char (U+0001) so the run-of-spaces collapse below
  // can't eat it; it becomes real spaces as the final step.
  let listDepth = 0;
  text = text.replace(
    /<\/?(?:ul|ol)\b[^>]*>|<li\b[^>]*>|<\/li>/gi,
    (tag) => {
      const t = tag.toLowerCase();
      if (t.startsWith("</li")) return "\n";
      if (t.startsWith("<li")) {
        return "\u0001".repeat(Math.max(0, listDepth - 1)) + "\u2022 ";
      }
      // <ul>/<ol> open increases depth; the matching close decreases it.
      if (t.startsWith("</")) listDepth = Math.max(0, listDepth - 1);
      else listDepth += 1;
      return "";
    },
  );
  text = text.replace(/<[^>]+>/g, "");
  text = text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
  text = text.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)));
  text = text.replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
  text = text.replace(/[ \t]+/g, " ");
  // Tiptap wraps list-item content in <p>, so <li><p>x</p></li> produces
  // both </p>\n and </li>\n — a blank line between every bullet. Collapse
  // any newline run that precedes a bullet so list items stack tightly,
  // like dashes followed by Enter.
  text = text.replace(/\n+(?=\u0001*•)/g, "\n");
  text = text.replace(/\n{3,}/g, "\n\n");
  // Convert indent sentinels to real spaces now the whitespace-collapse
  // passes are done: two spaces per nesting level.
  text = text.replace(/\u0001/g, "  ");
  return text.trim();
}

// ─── Mark-aware run parsing ──────────────────────────────────────────────────
// Tiptap descriptions can contain inline <strong>/<b>, <em>/<i> and <u>
// marks. The board-agenda PDF renders with react-pdf, which supports nested
// <Text> for mixed runs within a line, so htmlToRunLines preserves those
// marks (plus list bullets/nesting) instead of flattening straight to plain
// text like htmlToPlainText does for line-based fields (minutes, motions,
// etc).
//
// All four Inter faces are registered (src/lib/pdf/inter-font.ts), so
// bold+italic together resolves rather than falling back. Underline needs no
// font face — react-pdf draws it as a line via textDecoration.

export interface TextRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface RunLine {
  runs: TextRun[];
  indent: number;
  bullet: boolean;
}

/**
 * react-pdf style for a run's marks, or undefined when it carries none — every
 * renderer of these runs applies marks the same way, so they share this rather
 * than each spreading the flags inline.
 */
export function runStyle(
  run: TextRun
): { fontWeight?: "bold"; fontStyle?: "italic"; textDecoration?: "underline" } | undefined {
  if (!run.bold && !run.italic && !run.underline) return undefined;
  return {
    ...(run.bold ? { fontWeight: "bold" as const } : {}),
    ...(run.italic ? { fontStyle: "italic" as const } : {}),
    ...(run.underline ? { textDecoration: "underline" as const } : {}),
  };
}

function decodeRunEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function parseInlineRuns(html: string): TextRun[] {
  const runs: TextRun[] = [];
  // Depth counters rather than booleans: Tiptap can nest the same mark (a bold
  // run inside a bold paragraph), and a flat flag would clear on the inner
  // closing tag and un-bold the rest of the line.
  const parts = html.split(/(<\/?(?:strong|b|em|i|u)[^>]*>)/i);
  let boldDepth = 0;
  let italicDepth = 0;
  let underlineDepth = 0;
  for (const part of parts) {
    if (/^<(strong|b)[^>]*>$/i.test(part)) {
      boldDepth++;
      continue;
    }
    if (/^<\/(strong|b)>$/i.test(part)) {
      boldDepth = Math.max(0, boldDepth - 1);
      continue;
    }
    if (/^<(em|i)[^>]*>$/i.test(part)) {
      italicDepth++;
      continue;
    }
    if (/^<\/(em|i)>$/i.test(part)) {
      italicDepth = Math.max(0, italicDepth - 1);
      continue;
    }
    if (/^<u[^>]*>$/i.test(part)) {
      underlineDepth++;
      continue;
    }
    if (/^<\/u>$/i.test(part)) {
      underlineDepth = Math.max(0, underlineDepth - 1);
      continue;
    }
    const cleaned = decodeRunEntities(part.replace(/<[^>]+>/g, "")).replace(/\s+/g, " ");
    if (cleaned.trim())
      runs.push({
        text: cleaned,
        bold: boldDepth > 0,
        italic: italicDepth > 0,
        underline: underlineDepth > 0,
      });
  }
  return runs;
}

function emitRunLines(innerHtml: string, indent: number, bullet: boolean, out: RunLine[]) {
  const chunks = innerHtml.split(/<br\s*\/?>/gi);
  chunks.forEach((chunk, i) => {
    const runs = parseInlineRuns(chunk);
    if (runs.length > 0) out.push({ runs, indent, bullet: bullet && i === 0 });
  });
}

// Split a <ul>/<ol> block into its top-level <li> contents. A regex like
// /<li>([\s\S]*?)<\/li>/ can't do this correctly once lists nest — the
// non-greedy match latches onto the nested <li>'s closing tag instead of the
// outer one — so this walks <li>/</li> tokens tracking depth instead.
function splitTopLevelListItems(listHtml: string): string[] {
  const items: string[] = [];
  const tagRe = /<li\b[^>]*>|<\/li>/gi;
  let depth = 0;
  let start = -1;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(listHtml)) !== null) {
    if (m[0][1] === "/") {
      depth--;
      if (depth === 0 && start !== -1) {
        items.push(listHtml.slice(start, m.index));
        start = -1;
      }
    } else {
      if (depth === 0) start = m.index + m[0].length;
      depth++;
    }
  }
  return items;
}

function collectListRunLines(listHtml: string, depth: number, out: RunLine[]) {
  for (const inner of splitTopLevelListItems(listHtml)) {
    const nested = inner.match(/<(ul|ol)\b[^>]*>[\s\S]*<\/\1>/i);
    const own = nested && typeof nested.index === "number"
      ? inner.slice(0, nested.index) + inner.slice(nested.index + nested[0].length)
      : inner;
    emitRunLines(own, depth, true, out);
    if (nested) collectListRunLines(nested[0], depth + 1, out);
  }
}

// Index just past the closing tag that balances the <ul>/<ol> opened at
// `fromIndex` (which points right after that opening tag). <ul> can nest
// <ol> and vice versa, so both tag names count toward the same depth.
function findListBlockEnd(html: string, fromIndex: number): number {
  const re = /<(?:ul|ol)\b[^>]*>|<\/(?:ul|ol)>/gi;
  re.lastIndex = fromIndex;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    if (m[0][1] === "/") {
      depth--;
      if (depth === 0) return m.index + m[0].length;
    } else {
      depth++;
    }
  }
  return html.length;
}

// Convert rich-text HTML into an ordered list of lines, each a sequence of
// bold/normal runs, preserving paragraph breaks and nested list bullets.
export function htmlToRunLines(html: string | null | undefined): RunLine[] {
  if (!html) return [];
  const out: RunLine[] = [];
  const content = html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/?(html|body|div|span)[^>]*>/gi, "");

  // Matches opening tags only — closing bounds are resolved per-tag below,
  // since <ul>/<ol> need nesting-aware matching (see findListBlockEnd) while
  // <p>/<h#> don't self-nest and a simple indexOf suffices.
  const openRe = /<(p|ul|ol|h[1-6])\b[^>]*>/gi;
  let cursor = 0;
  let m: RegExpExecArray | null;
  while ((m = openRe.exec(content)) !== null) {
    if (m.index < cursor) continue;
    if (m.index > cursor) emitRunLines(content.slice(cursor, m.index), 0, false, out);
    const tag = m[1].toLowerCase();
    const openEnd = m.index + m[0].length;
    let blockEnd: number;
    if (tag === "ul" || tag === "ol") {
      blockEnd = findListBlockEnd(content, openEnd);
      collectListRunLines(content.slice(m.index, blockEnd), 0, out);
    } else {
      const closeTag = `</${tag}>`;
      const closeIdx = content.toLowerCase().indexOf(closeTag, openEnd);
      blockEnd = closeIdx === -1 ? content.length : closeIdx + closeTag.length;
      emitRunLines(content.slice(openEnd, closeIdx === -1 ? content.length : closeIdx), 0, false, out);
    }
    cursor = blockEnd;
    openRe.lastIndex = blockEnd;
  }
  if (cursor < content.length) emitRunLines(content.slice(cursor), 0, false, out);

  return out;
}

// ─── Rich-text blocks (text + tables) ───────────────────────────────────────
// Tiptap descriptions can contain <table> markup. htmlToBlocks splits a
// description into an ordered sequence of run-line blocks (bold-aware) and
// table blocks so renderers can lay tables out as real grids.

export type DescriptionBlock =
  | { kind: "text"; lines: RunLine[] }
  | { kind: "table"; rows: string[][]; hasHeader: boolean };

const TABLE_RE = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
const ROW_RE = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CELL_RE = /<(td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi;

export function htmlToBlocks(html: string | null | undefined): DescriptionBlock[] {
  if (!html) return [];
  if (!/<table\b/i.test(html)) {
    const lines = htmlToRunLines(html);
    return lines.length ? [{ kind: "text", lines }] : [];
  }

  const blocks: DescriptionBlock[] = [];
  let cursor = 0;
  TABLE_RE.lastIndex = 0;
  let tableMatch: RegExpExecArray | null;

  while ((tableMatch = TABLE_RE.exec(html)) !== null) {
    if (tableMatch.index > cursor) {
      const before = htmlToRunLines(html.slice(cursor, tableMatch.index));
      if (before.length) blocks.push({ kind: "text", lines: before });
    }

    const rows: string[][] = [];
    let hasHeader = false;
    const inner = tableMatch[1];
    ROW_RE.lastIndex = 0;
    let rowMatch: RegExpExecArray | null;
    let rowIndex = 0;
    while ((rowMatch = ROW_RE.exec(inner)) !== null) {
      const cells: string[] = [];
      let rowHasTh = false;
      CELL_RE.lastIndex = 0;
      let cellMatch: RegExpExecArray | null;
      while ((cellMatch = CELL_RE.exec(rowMatch[1])) !== null) {
        if (cellMatch[1].toLowerCase() === "th") rowHasTh = true;
        const cellText = htmlToPlainText(cellMatch[2]).replace(/\s+/g, " ").trim();
        cells.push(cellText);
      }
      if (cells.length > 0) {
        if (rowIndex === 0 && rowHasTh) hasHeader = true;
        rows.push(cells);
        rowIndex++;
      }
    }

    if (rows.length > 0) blocks.push({ kind: "table", rows, hasHeader });
    cursor = tableMatch.index + tableMatch[0].length;
  }

  if (cursor < html.length) {
    const after = htmlToRunLines(html.slice(cursor));
    if (after.length) blocks.push({ kind: "text", lines: after });
  }

  return blocks;
}

export function formatDate(dateStr: string): string {
  return new Date(dateStr + "T00:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}


export interface TocAttachment {
  fileName: string;
  description?: string;
  isPrivate?: boolean;
}

export interface TocSection {
  title: string;
  isPrivate: boolean;
  motion?: string;
  description?: string;
  items: {
    title: string;
    status: string;
    attachmentCount: number;
    description?: string;
    recommendedAction?: string;
    recommendedActionType?: RecommendedActionType;
    privateNote?: string;
    attachments?: TocAttachment[];
  }[];
}

export interface MeetingInfo {
  title: string;
  type: string;
  date: string;
  time: string;
  location: string;
  districtName: string;
}

// ─── Color palette ────────────────────────────────────────────────────────────
export const navy      = rgb(0.059, 0.09,  0.165);  // primary-900 header text
export const teal      = rgb(0.02,  0.59,  0.4);    // emerald accent (icons, rec-action border)
export const tealBg    = rgb(0.9,   0.98,  0.95);   // rec-action box background
export const tealText  = rgb(0.024, 0.373, 0.275);  // rec-action text
export const blue      = rgb(0.145, 0.392, 0.918);  // info blue border (#2563eb)
export const blueBg    = rgb(0.937, 0.965, 1.0);    // info blue background (#eff6ff)
export const blueText  = rgb(0.059, 0.216, 0.631);  // info blue text (#0f37a1)
export const dark      = rgb(0.15,  0.15,  0.15);   // section names, item titles
export const gray      = rgb(0.35,  0.35,  0.35);   // description text
export const lightGray = rgb(0.65,  0.65,  0.65);   // attachment text, footer
export const divGray   = rgb(0.82,  0.82,  0.82);   // divider lines
export const labelGray = rgb(0.42,  0.42,  0.42);   // info bar labels

// ─── Layout constants ─────────────────────────────────────────────────────────
export const pageW   = 612;
export const pageH   = 792;
export const lm      = 46;   // left margin
export const rm      = 566;  // right margin
export const cw      = rm - lm; // 520 content width
export const secColW = 118;  // section column width (thinner — more room for items)
export const divX    = lm + secColW + 7;   // vertical divider x
export const itemX   = divX + 5;           // item col starts (item letters)
export const hdrItemX = itemX + 15;        // "ITEM" header label — extra breathing room from divider

export const MIN_FONT  = 12;
export const BODY_FONT = 12;   // item titles, section names, rec-action, desc, attachments
export const HEAD_FONT = 19;   // "Board Meeting Notice & Agenda"
export const SUB_HEAD  = 15;   // district name
export const TABLE_HDR = 12;   // "SECTION" / "ITEM" header labels (all-caps, so reads larger)
export const INFO_LABEL = 9;   // "DATE" / "TIME" / "LOCATION" labels (all-caps)
export const INFO_VAL  = 10;   // info bar values

// Letter prefix width — "A. " in Helvetica at BODY_FONT
export const LETTER_W  = 18;  // px reserved for "X. " prefix

// Split "A. Item title" → { letter: "A.", body: "Item title" }
export function splitItemTitle(title: string): { letter: string; body: string } {
  const m = title.match(/^([A-Z]\.|[A-Z]\.\d+\.|\d+(?:\.\d+)?\.)\s+([\s\S]*)/);
  if (m) return { letter: m[1], body: m[2] };
  return { letter: "", body: title };
}





// The basic public + board agenda renderers (used by the
// /api/meetings/[id]/agenda-pdf route) have moved to react-pdf:
//   - createBasicPublicAgenda → src/lib/pdf/agenda-pdf.tsx
//   - createBasicBoardAgenda  → src/ee/pdf/agenda-pdf-board.tsx
// Re-exported here so existing import paths continue to work.
export { createBasicPublicAgenda } from "./agenda-pdf";
