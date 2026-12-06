/**
 * Build a .docx from Minutes Mode per-item data (the `item_minutes` table).
 *
 * Style rule (per product): draft minutes are one body size with one line
 * spacing (`text-sizes.ts`), and no paragraph has space above or below it.
 * Only bold/italic differentiate — no heading styles — and a real blank line
 * follows each block (see `htmlToParagraphs`), since a blank line is what a
 * secretary can see and delete in Google Docs. A finalized document can also
 * carry the editor's larger sizes (rich mode, below). The other exception is
 * the letterhead, which copies the agenda packet's header
 * (`AgendaHeader` in `src/lib/pdf/agenda-pdf.tsx`): logo on the left, large
 * navy title and district beside it, a dark rule, then the date and location.
 * The typeface is Google Docs' default, Arial (`MINUTES_FONT`), so the minutes
 * read the same in the Google Doc, the Word file, the PDF and the editor.
 * The existing `buildMinutesDocx` (AI-generated minutes) uses headings and
 * sizes; keep these two builders separate so they don't drift.
 */
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  TableLayoutType,
  WidthType,
  LevelFormat,
  BorderStyle,
  ImageRun,
  VerticalAlign,
} from "docx";
import { parseDocument } from "htmlparser2";
import type { ChildNode, Element, Text } from "domhandler";
import {
  BLOCK_POINT_SIZES,
  MINUTES_FONT,
  MINUTES_LINE_HEIGHT,
  MINUTES_POINT_SIZE,
  type MinutesSize,
} from "@/lib/minutes/text-sizes";
import { stripEmptyBlocks } from "@/lib/minutes/finalized-html";

// Arial: Google Docs' default face, and installed with Word everywhere.
const FONT = MINUTES_FONT;
/** Body size in half-points. */
const BODY_SIZE = MINUTES_POINT_SIZE * 2;
/**
 * Every body paragraph's spacing, letterhead aside: nothing above or below,
 * 1.15 lines (Word counts a line as 240). Table cells too — their margins pad
 * them.
 */
const SPACING = { before: 0, after: 0, line: Math.round(240 * MINUTES_LINE_HEIGHT) };
// Every word of the minutes is black, letterhead included — unlike the agenda
// packet's navy header. The letterhead's two rules: a 1pt black one and a
// 0.5pt soft gray one. The title's size is the district's choice (`headerSize`).
const BLACK = "000000";
const DIV_GRAY = "D1D1D1";
/** The packet draws its logo at most 48pt tall — 64px at the 96dpi docx assumes. */
const LOGO_BOX_PX = 64;
/** ...and at most 144pt wide, so a wide logo is not shrunk to fit a square. */
const LOGO_MAX_WIDTH_PX = 192;
/** The packet's 12pt gap between logo and text, in twips. */
const LOGO_GAP = 240;
const TWIPS_PER_PX = 15;
const MARGIN = 720; // 0.5 inch in twips
const CONTENT_WIDTH = 12240 - 2 * MARGIN; // US Letter
const ITEM_INDENT = 360; // 0.25 inch — applied to everything under a section heading
const NUMBERED_LIST_REF = "minutes-mode-numbered";

// Element type the walker emits — Document.sections.children accepts this union.
import { resolveTimeZone } from "@/lib/time-zones";
import {
  DEFAULT_MINUTES_HEADER_SIZE,
  headerImageBoxPt,
  imageSize,
  type MinutesHeaderLayout,
} from "@/lib/minutes/header-image";
import { resolveNotes } from "@/lib/minutes-notes";
import { splitTitle } from "@/lib/agenda-titles";
import { minutesTitle, type MinutesLetterhead } from "@/lib/minutes/finalized-doc";

function hasHtmlText(html: string): boolean {
  return html.replace(/<[^>]+>/g, "").trim().length > 0;
}
import {
  hasAnyMotionData,
  DEFAULT_MOTION_STYLE,
  motionSentenceRuns,
  runsToLines,
  type MotionStyle,
  type MotionSentenceData,
  type Vote,
  type MotionResult,
} from "@/lib/minutes-sentence";

type FlowChild = Paragraph | Table;
type ListType = "ul" | "ol";

export type { Vote, MotionResult };

/**
 * Motion/vote data shared by items and sections. The sentence these fields
 * print is built by `motionSentenceRuns` in `src/lib/minutes-sentence.ts`,
 * which the paper minutes editor renders from too — so the screen and the
 * file cannot word the same motion differently.
 */
export type MotionData = MotionSentenceData;

export interface MinutesModeItem extends MotionData {
  title: string;
  notesHtml: string;
  /**
   * The agenda item's own description (pre-meeting text). Used as a fallback
   * when `notesHtml` is empty so the export still has substance for items
   * that weren't actively note-taken during the meeting.
   */
  descriptionHtml: string;
}

export interface MinutesModeSection extends MotionData {
  title: string;
  items: MinutesModeItem[];
  /** Live section-level notes captured during the meeting (HTML). Optional. */
  notesHtml?: string;
  /** Section's planning description (HTML). Used as fallback when notesHtml is empty. */
  descriptionHtml?: string;
}

export interface BuildMinutesModeDocxArgs {
  districtName: string;
  meetingTitle: string;
  /** ISO date (`meeting.date`) — feeds `motionSentenceRuns`' "Recorded at"
   *  math, not the printed header. Keep this the raw meeting date even when
   *  `headerDateLabel` is overridden, or every recorded-time calculation in
   *  the document breaks. */
  meetingDate: string;
  /** What the header's date/time line prints — the paper editor's computed
   *  default or its letterhead override, already formatted for display.
   *  Falls back to the raw `meetingDate` when omitted. */
  headerDateLabel?: string;
  /** The header's location line. Omitted entirely when empty, same as the
   *  paper editor's letterhead. */
  headerLocation?: string;
  sections: MinutesModeSection[];
  /** id → display name for every user referenced in motions or votes. */
  memberNames: Record<string, string>;
  /** District IANA zone, deciding what a recorded time reads as. */
  timeZone?: string;
  /** The district's logo (PNG or JPEG) — the same bytes the packet header
   *  draws. Omitted, the letterhead is text only. */
  logoBytes?: Uint8Array;
  /** Where the header image sits. Omitted → "left", the original letterhead. */
  headerLayout?: MinutesHeaderLayout;
  /** The letterhead title and district lines' size. Omitted → the default. */
  headerSize?: MinutesSize;
  /**
   * "outline" (the default) prints titles as the agenda has them — "1. Opening",
   * "A. Welcome" — with items indented under their section. "narrative" drops
   * the prefixes and every indent: each title just starts a new line.
   */
  style?: "outline" | "narrative";
  /** How each motion reads. Omitted → the default lines. */
  motionStyle?: MotionStyle;
}

// ---------------------------------------------------------------------------
// TextRun helpers — body size, bold/italic only
// ---------------------------------------------------------------------------

interface RunStyle {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  /** Letterhead only — half-points. Body text leaves it to BODY_SIZE. */
  size?: number;
  color?: string;
}

function run(text: string, style: RunStyle = {}): TextRun {
  return new TextRun({
    text,
    bold: style.bold,
    italics: style.italic,
    underline: style.underline ? {} : undefined,
    font: { name: FONT },
    size: style.size ?? BODY_SIZE,
    color: style.color,
  });
}

interface ParagraphOpts {
  bullet?: number;
  /** Numbered-list level (0-based). Mutually exclusive with `bullet`. */
  numbered?: number;
  alignment?: (typeof AlignmentType)[keyof typeof AlignmentType];
  /** Left indent in twips. Bulleted paragraphs add this to the bullet position. */
  indent?: number;
  /** Extra left indent in twips from the block's own margin (finalized minutes). */
  extraIndent?: number;
  /** Absolute list-paragraph indent in twips, for a list the author indented. */
  listIndent?: { left: number; hanging: number };
}

function paragraph(children: TextRun[], opts: ParagraphOpts = {}): Paragraph {
  return new Paragraph({
    spacing: SPACING,
    bullet: opts.bullet !== undefined ? { level: opts.bullet } : undefined,
    numbering:
      opts.numbered !== undefined
        ? { reference: NUMBERED_LIST_REF, level: opts.numbered }
        : undefined,
    alignment: opts.alignment,
    indent: opts.listIndent ?? (opts.indent ? { left: opts.indent } : undefined),
    children,
  });
}

/** Every paragraph `blankLine` made — so a document never ends on one. */
const blankLines = new WeakSet<Paragraph>();

function blankLine(indent?: number): Paragraph {
  const p = new Paragraph({
    spacing: SPACING,
    indent: indent ? { left: indent } : undefined,
    children: [run(" ")],
  });
  blankLines.add(p);
  return p;
}

// ---------------------------------------------------------------------------
// HTML → docx walker (Option B: faithful render)
//
// Tags handled: <p>, <ul>, <ol>, <li>, <strong>/<b>, <em>/<i>, <br>,
// <h1>..<h6> (rendered as bold body-size paragraphs, NOT Word heading styles).
// Unknown tags pass through their text children.
//
// `rich` is the finalized document's mode. Draft minutes export with bold/
// italic only (the style rule above); a finalized document is typed in an
// editor that offers sizes, underline, alignment and indents, so in that mode
// a heading takes the size it stands for (BLOCK_POINT_SIZES), <u> underlines
// instead of italicising, and a paragraph's text-align and indent carry over.
// ---------------------------------------------------------------------------

interface WalkMode {
  rich: boolean;
}

const PLAIN: WalkMode = { rich: false };
const RICH: WalkMode = { rich: true };

/** `style="text-align: center"` → the docx alignment, rich mode only. */
function alignmentOf(
  el: Element,
  mode: WalkMode
): (typeof AlignmentType)[keyof typeof AlignmentType] | undefined {
  if (!mode.rich) return undefined;
  const match = (el.attribs?.style ?? "").match(/text-align:\s*(left|right|center|justify)/i);
  switch (match?.[1]?.toLowerCase()) {
    case "center":
      return AlignmentType.CENTER;
    case "right":
      return AlignmentType.RIGHT;
    case "justify":
      return AlignmentType.JUSTIFIED;
    default:
      return undefined;
  }
}

/** `style="margin-left: 1.5in"` → twips, rich mode only (the Indent extension). */
function indentOf(el: Element, mode: WalkMode): number | undefined {
  if (!mode.rich) return undefined;
  const m = (el.attribs?.style ?? "").match(/margin-left:\s*(\d+(?:\.\d+)?)in/i);
  return m ? Math.round(Number(m[1]) * 1440) : undefined;
}

function isElement(n: ChildNode): n is Element {
  return n.type === "tag";
}

function isText(n: ChildNode): n is Text {
  return n.type === "text";
}

/** Flatten inline content into TextRuns, respecting bold/italic state. */
function inlineRuns(nodes: ChildNode[], style: RunStyle, mode: WalkMode = PLAIN): TextRun[] {
  const runs: TextRun[] = [];
  for (const node of nodes) {
    if (isText(node)) {
      if (node.data) runs.push(run(node.data, style));
      continue;
    }
    if (!isElement(node)) continue;
    const tag = node.name.toLowerCase();
    if (tag === "br") {
      runs.push(new TextRun({ break: 1, font: { name: FONT }, size: BODY_SIZE }));
      continue;
    }
    if (tag === "strong" || tag === "b") {
      runs.push(...inlineRuns(node.children, { ...style, bold: true }, mode));
      continue;
    }
    if (tag === "u" && mode.rich) {
      runs.push(...inlineRuns(node.children, { ...style, underline: true }, mode));
      continue;
    }
    if (tag === "em" || tag === "i" || tag === "u") {
      runs.push(...inlineRuns(node.children, { ...style, italic: true }, mode));
      continue;
    }
    // Unknown inline tag — emit children with the surrounding style.
    runs.push(...inlineRuns(node.children, style, mode));
  }
  return runs;
}

/**
 * Cell paragraphs for a `<td>`/`<th>` — handles inline text + nested blocks.
 * Header (`<th>`) cells get bold runs applied across their text content.
 */
function cellParagraphs(cell: Element, isHeader: boolean, mode: WalkMode): Paragraph[] {
  const hasBlock = cell.children.some(
    (c) => isElement(c) && /^(p|ul|ol|h[1-6]|table|br)$/i.test(c.name)
  );

  if (!hasBlock) {
    const runs = inlineRuns(cell.children, isHeader ? { bold: true } : {}, mode);
    return [paragraph(runs.length > 0 ? runs : [run("")])];
  }

  const cellOut: FlowChild[] = [];
  walkInto(cellOut, cell.children, [], null, undefined, true, mode);
  const paras = cellOut.filter((n): n is Paragraph => n instanceof Paragraph);
  // Header cells with nested block content keep their inline styling as-is;
  // editors rarely emit nested blocks inside <th>, so the loss is negligible.
  return paras.length > 0 ? paras : [paragraph([run("")])];
}

/**
 * Build a docx Table from an HTML <table> element. Walks <thead>/<tbody>/
 * <tfoot> transparently and emits one TableRow per <tr>. <th> cells are
 * bolded; whether they live in <thead> or just at the top of <tbody> is
 * the editor's choice — we treat any <th> as a header cell.
 */
function htmlTable(el: Element, mode: WalkMode): Table {
  const rowCells: Element[][] = [];
  const rowMeta: Array<{ header: boolean }> = [];

  function collectRows(node: Element, headerRowDefault: boolean): void {
    for (const child of node.children) {
      if (!isElement(child)) continue;
      const tag = child.name.toLowerCase();
      if (tag === "tr") {
        const tds: Element[] = [];
        let rowHasTh = false;
        for (const td of child.children) {
          if (!isElement(td)) continue;
          const cellTag = td.name.toLowerCase();
          if (cellTag !== "td" && cellTag !== "th") continue;
          const isHeader = cellTag === "th";
          if (isHeader) rowHasTh = true;
          tds.push(td);
        }
        if (tds.length > 0) {
          rowCells.push(tds);
          rowMeta.push({ header: headerRowDefault || rowHasTh });
        }
        continue;
      }
      if (tag === "thead") collectRows(child, true);
      else if (tag === "tbody" || tag === "tfoot") collectRows(child, false);
    }
  }

  collectRows(el, false);

  // Explicit DXA widths: a percentage table with no column widths imports into
  // Google Docs with every column squeezed to a sliver.
  const colCount = Math.max(1, ...rowCells.map((r) => r.length));
  const colWidth = Math.floor(CONTENT_WIDTH / colCount);
  const columnWidths = Array.from({ length: colCount }, () => colWidth);
  const rows = rowCells.map(
    (tds, i) =>
      new TableRow({
        tableHeader: rowMeta[i].header,
        children: tds.map(
          (td) =>
            new TableCell({
              width: { size: colWidth, type: WidthType.DXA },
              margins: { top: 60, bottom: 60, left: 100, right: 100 },
              children: cellParagraphs(td, td.name.toLowerCase() === "th", mode),
            })
        ),
      })
  );

  return new Table({
    width: { size: colWidth * colCount, type: WidthType.DXA },
    columnWidths,
    layout: TableLayoutType.FIXED,
    rows,
  });
}

/**
 * Append block-level children produced from `nodes` into `out`. Tracks the
 * surrounding list-type stack so `<li>` knows whether to emit a bullet or a
 * numbered paragraph. `leadRef` lets the caller consume the lead exactly
 * once across the whole walk (consumed by the first paragraph emitted, or
 * by a standalone paragraph if a table is emitted first).
 */
function walkInto(
  out: FlowChild[],
  nodes: ChildNode[],
  listStack: ListType[],
  leadRef: { lead: TextRun[]; consumed: boolean } | null,
  indent: number | undefined,
  inCell: boolean,
  mode: WalkMode = PLAIN
): void {
  function appendPara(runs: TextRun[], extra: ParagraphOpts = {}): void {
    const finalRuns: TextRun[] = [];
    if (leadRef && !leadRef.consumed) {
      finalRuns.push(...leadRef.lead);
      leadRef.consumed = true;
    }
    finalRuns.push(...runs);
    if (finalRuns.length === 0) return;
    const left = inCell ? undefined : (indent ?? 0) + (extra.extraIndent ?? 0) || undefined;
    out.push(paragraph(finalRuns, { ...extra, indent: left }));
  }

  function flushLeadAsOwnParagraph(): void {
    if (leadRef && !leadRef.consumed) {
      out.push(paragraph(leadRef.lead, { indent: inCell ? undefined : indent }));
      leadRef.consumed = true;
    }
  }

  for (const node of nodes) {
    if (isText(node)) {
      if (node.data && node.data.trim().length > 0) {
        appendPara([run(node.data)]);
      }
      continue;
    }
    if (!isElement(node)) continue;
    const tag = node.name.toLowerCase();
    if (tag === "p") {
      let pRuns = inlineRuns(node.children, {}, mode);
      // An empty paragraph is a typed blank line; in the finalized document it
      // must keep its height rather than be skipped. An editor's `<p><br></p>`
      // is the same blank line: left as a line break inside a paragraph, Word
      // draws it two lines tall.
      const onlyBreaks = node.children.every(
        (c) =>
          (isElement(c) && c.name.toLowerCase() === "br") ||
          (c.type === "text" && c.data.trim() === ""),
      );
      if (mode.rich && (pRuns.length === 0 || onlyBreaks)) pRuns = [run(" ")];
      appendPara(pRuns, {
        alignment: alignmentOf(node, mode),
        extraIndent: indentOf(node, mode),
      });
      continue;
    }
    if (tag === "ul" || tag === "ol") {
      // The author's own indent on a list (rich mode only) shifts it as a block.
      const listLeft = inCell ? 0 : indentOf(node, mode) ?? 0;
      walkInto(out, node.children, [...listStack, tag], leadRef, listLeft ? (indent ?? 0) + listLeft : indent, inCell, mode);
      continue;
    }
    if (tag === "li") {
      const listType = listStack[listStack.length - 1] ?? "ul";
      const level = Math.max(0, listStack.length - 1);
      // Split <li> into leading inline content + nested blocks.
      const inline: ChildNode[] = [];
      const blocks: ChildNode[] = [];
      for (const child of node.children) {
        if (isElement(child) && /^(ul|ol|p|h[1-6]|table)$/i.test(child.name)) {
          blocks.push(child);
        } else {
          inline.push(child);
        }
      }
      const runs = inlineRuns(inline, {}, mode);
      const opts: ParagraphOpts = {
        ...(listType === "ol" ? { numbered: level } : { bullet: level }),
        // Word's own list positions, plus the list's indent, set outright because
        // a paragraph indent replaces the list level's rather than adding to it.
        listIndent:
          mode.rich && indent && !inCell ? { left: 720 * (level + 1) + indent, hanging: 360 } : undefined,
      };
      appendPara(runs, opts);
      if (blocks.length > 0) walkInto(out, blocks, listStack, leadRef, indent, inCell, mode);
      continue;
    }
    if (/^h[1-6]$/.test(tag)) {
      const level = tag === "h1" || tag === "h2" ? tag : "h3";
      const size = mode.rich ? BLOCK_POINT_SIZES[level] * 2 : undefined;
      appendPara(inlineRuns(node.children, { bold: true, size }, mode), {
        alignment: alignmentOf(node, mode),
        extraIndent: indentOf(node, mode),
      });
      continue;
    }
    if (tag === "table") {
      // Title lead can't be embedded in a table — emit it as its own
      // paragraph above the table so the item still has its labeled lead-in.
      flushLeadAsOwnParagraph();
      out.push(htmlTable(node, mode));
      continue;
    }
    if (tag === "br") {
      out.push(blankLine(inCell ? undefined : indent));
      continue;
    }
    // Unknown block tag — recurse so we don't lose nested content.
    walkInto(out, node.children, listStack, leadRef, indent, inCell, mode);
  }
}

/**
 * Convert a stored notes HTML blob into docx flow children (paragraphs and
 * tables). `lead` is prepended (as a bold run) to the first emitted paragraph,
 * or — if the first child is a table — emitted as its own paragraph just
 * above the table. If there are no block children at all, a paragraph with
 * just the lead is produced.
 *
 * `gaps` puts a blank line after each top-level block (a paragraph, a whole
 * list, a table) — the draft export's spacing. The finalized document passes
 * false: its blank lines are already in it, as paragraphs the secretary sees.
 */
function htmlToParagraphs(
  html: string,
  lead: TextRun[] | null,
  indent?: number,
  mode: WalkMode = PLAIN,
  gaps = false
): FlowChild[] {
  const doc = parseDocument(html || "", { decodeEntities: true });
  const out: FlowChild[] = [];
  const leadRef = lead ? { lead, consumed: false } : null;
  if (gaps) {
    for (const node of doc.children as ChildNode[]) {
      const before = out.length;
      walkInto(out, [node], [], leadRef, indent, false, mode);
      if (out.length > before) out.push(blankLine(indent));
    }
  } else {
    walkInto(out, doc.children as ChildNode[], [], leadRef, indent, false, mode);
  }
  if (leadRef && !leadRef.consumed) {
    out.push(paragraph(leadRef.lead, { indent }));
    if (gaps) out.push(blankLine(indent));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Motion + vote paragraph
// ---------------------------------------------------------------------------

/** The motion's lines (see motionSentenceRuns), one paragraph each and no
 *  blank line between them, so they read as one block. How many lines, and
 *  what they say, is the district's `motionStyle`. */
function motionParagraphs(
  item: MotionData,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string,
  motionStyle: MotionStyle,
  indent?: number
): Paragraph[] {
  const runs = motionSentenceRuns(item, memberNames, meetingDate, timeZone, motionStyle);
  return runsToLines(runs).map((line) =>
    paragraph(
      line.map((r) => run(r.text, { bold: r.bold })),
      { indent }
    )
  );
}

// ---------------------------------------------------------------------------
// Section + item rendering
// ---------------------------------------------------------------------------

/** A title as the chosen style prints it: prefix kept (outline) or dropped. */
function styledTitle(title: string, style: "outline" | "narrative"): string {
  return style === "narrative" ? splitTitle(title).name : title;
}

function sectionHeading(title: string, style: "outline" | "narrative"): Paragraph {
  return paragraph([run(styledTitle(title, style), { bold: true })]);
}

function sectionNotesParagraphs(section: MinutesModeSection): FlowChild[] {
  // A description the secretary deleted stays deleted — see resolveNotes.
  // Empty lines typed into the field go: the blank lines are ours to place.
  const noteSource = stripEmptyBlocks(resolveNotes(section.notesHtml, section.descriptionHtml));
  if (!hasHtmlText(noteSource)) return [];
  return htmlToParagraphs(noteSource, null, undefined, PLAIN, true);
}

function itemParagraphs(
  item: MinutesModeItem,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string,
  style: "outline" | "narrative",
  motionStyle: MotionStyle
): FlowChild[] {
  const out: FlowChild[] = [];
  // Outline indents everything under a section heading; narrative indents nothing.
  const indent = style === "outline" ? ITEM_INDENT : undefined;

  const title = styledTitle(item.title, style);

  // Written notes win, even written-to-empty; the description only fills a
  // field nobody has touched — see resolveNotes. Empty lines typed into the
  // field go: the blank lines are ours to place.
  const resolved = stripEmptyBlocks(resolveNotes(item.notesHtml, item.descriptionHtml));
  const noteSource = hasHtmlText(resolved) ? resolved : "";

  if (noteSource) {
    // "Title: " runs into the first paragraph of the notes.
    out.push(...htmlToParagraphs(noteSource, [run(`${title}: `, { bold: true })], indent, PLAIN, true));
  } else {
    // Nothing follows the title on its line, so no colon.
    out.push(paragraph([run(title, { bold: true })], { indent }), blankLine(indent));
  }

  if (hasAnyMotionData(item)) {
    out.push(...motionParagraphs(item, memberNames, meetingDate, timeZone, motionStyle, indent));
    out.push(blankLine(indent));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Letterhead — the agenda packet's header, in Word terms
// ---------------------------------------------------------------------------


/**
 * The logo scaled to fit the packet's logo box (a height cap and a wider width
 * cap), aspect ratio kept. `widthPx` sizes the column beside it.
 */
function logoRun(bytes: Uint8Array, alt?: string): { run: ImageRun; widthPx: number } | null {
  const size = imageSize(bytes);
  if (!size || size.width <= 0 || size.height <= 0) return null;
  const scale = Math.min(LOGO_BOX_PX / size.height, LOGO_MAX_WIDTH_PX / size.width);
  const width = Math.max(1, Math.round(size.width * scale));
  const height = Math.max(1, Math.round(size.height * scale));
  return {
    run: new ImageRun({
      type: size.type,
      data: Buffer.from(bytes),
      transformation: { width, height },
      altText: alt ? { name: "Letterhead", description: alt, title: alt } : undefined,
    }),
    widthPx: width,
  };
}

/** A banner header image, scaled into the layout's box. */
function bannerRun(
  bytes: Uint8Array,
  layout: Exclude<MinutesHeaderLayout, "left">,
  alt?: string
): ImageRun | null {
  const size = imageSize(bytes);
  if (!size || size.width <= 0 || size.height <= 0) return null;
  const box = headerImageBoxPt(layout, size);
  return new ImageRun({
    type: size.type,
    data: Buffer.from(bytes),
    transformation: {
      width: Math.max(1, Math.round((box.width * 4) / 3)),
      height: Math.max(1, Math.round((box.height * 4) / 3)),
    },
    altText: alt ? { name: "Letterhead", description: alt, title: alt } : undefined,
  });
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };

/** A paragraph that is only a horizontal rule — the packet's divider lines. */
function rule(sizeEighths: number, color: string, after: number): Paragraph {
  return new Paragraph({
    spacing: { before: 0, after },
    border: { bottom: { style: BorderStyle.SINGLE, size: sizeEighths, color, space: 1 } },
    children: [],
  });
}

interface LetterheadLine {
  text: string;
  bold?: boolean;
}

/**
 * The agenda packet's header: logo beside two strong navy lines, a dark rule,
 * the date/time/location lines, then a soft rule.
 */
function letterheadBlock(head: {
  title: string;
  districtName: string;
  logoBytes?: Uint8Array;
  /** Omitted → "left", the original letterhead. */
  layout?: MinutesHeaderLayout;
  /** Title and district size, points. Omitted → the default. */
  size?: MinutesSize;
  lines: LetterheadLine[];
}): FlowChild[] {
  const layout = head.layout ?? "left";
  const headSize = (head.size ?? DEFAULT_MINUTES_HEADER_SIZE) * 2;
  const hasImage = !!head.logoBytes && head.logoBytes.length > 0;
  const align = layout === "left" ? undefined : AlignmentType.CENTER;
  const titleLines = [
    new Paragraph({
      alignment: align,
      spacing: { before: 0, after: 60 },
      children: [run(head.title, { bold: true, size: headSize })],
    }),
    new Paragraph({
      alignment: align,
      spacing: { before: 0, after: 0 },
      children: [run(head.districtName, { bold: true, size: headSize })],
    }),
  ];

  const banner =
    hasImage && layout !== "left" ? bannerRun(head.logoBytes!, layout, head.districtName) : null;
  const logo = hasImage && !banner && layout === "left" ? logoRun(head.logoBytes!) : null;
  const out: FlowChild[] = [];
  if (banner) {
    // A centered image paragraph over the text — plain paragraphs, no table, so
    // Word and the Google Docs import agree on it.
    out.push(
      new Paragraph({
        alignment: AlignmentType.CENTER,
        spacing: { before: 0, after: layout === "center" ? 120 : 0 },
        children: [banner],
      })
    );
    // "image-only": the banner is the title block. The rule below still draws.
    if (layout === "center") out.push(...titleLines);
  } else if (logo) {
    const logoCol = logo.widthPx * TWIPS_PER_PX + LOGO_GAP;
    // A borderless two-column table: the only layout that survives both Word
    // and the Google Docs import with the logo beside the text, not above it.
    out.push(
      new Table({
        width: { size: CONTENT_WIDTH, type: WidthType.DXA },
        columnWidths: [logoCol, CONTENT_WIDTH - logoCol],
        borders: {
          top: NO_BORDER,
          bottom: NO_BORDER,
          left: NO_BORDER,
          right: NO_BORDER,
          insideHorizontal: NO_BORDER,
          insideVertical: NO_BORDER,
        },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                width: { size: logoCol, type: WidthType.DXA },
                margins: { top: 0, bottom: 0, left: 0, right: 0 },
                verticalAlign: VerticalAlign.CENTER,
                children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: [logo.run] })],
              }),
              new TableCell({
                width: { size: CONTENT_WIDTH - logoCol, type: WidthType.DXA },
                margins: { top: 0, bottom: 0, left: 0, right: 0 },
                verticalAlign: VerticalAlign.CENTER,
                children: titleLines,
              }),
            ],
          }),
        ],
      })
    );
  } else {
    out.push(...titleLines);
  }

  out.push(
    rule(8, BLACK, 160),
    ...head.lines
      .filter((l) => l.text)
      .map(
        (l) =>
          new Paragraph({
            spacing: { before: 0, after: 40 },
            children: [run(l.text, { bold: l.bold })],
          })
      ),
    rule(4, DIV_GRAY, 240)
  );
  return out;
}

function letterhead(args: BuildMinutesModeDocxArgs): FlowChild[] {
  return letterheadBlock({
    title: minutesTitle(args.meetingTitle),
    districtName: args.districtName,
    logoBytes: args.logoBytes,
    layout: args.headerLayout,
    size: args.headerSize,
    lines: [
      { text: args.headerDateLabel ?? args.meetingDate, bold: true },
      { text: args.headerLocation ?? "" },
    ],
  });
}

/** Font, numbering and margins every minutes .docx shares. */
function packMinutes(title: string, description: string, children: FlowChild[]): Promise<Buffer> {
  const doc = new Document({
    creator: "BoardDrive",
    title,
    description,
    styles: {
      default: {
        document: { run: { font: FONT, size: BODY_SIZE, color: BLACK } },
      },
    },
    numbering: {
      config: [
        {
          reference: NUMBERED_LIST_REF,
          // Google Docs' list positions (LIST_*_INDENT_PT): the number at 0.25"
          // and the text at 0.5", half an inch further per level — where the
          // bullets already sit.
          levels: (
            [
              [LevelFormat.DECIMAL, "%1."],
              [LevelFormat.LOWER_LETTER, "%2."],
              [LevelFormat.LOWER_ROMAN, "%3."],
              [LevelFormat.DECIMAL, "%4."],
            ] as const
          ).map(([format, text], level) => ({
            level,
            format,
            text,
            alignment: AlignmentType.START,
            style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
          })),
        },
      ],
    },
    sections: [
      {
        properties: {
          page: {
            margin: {
              top: MARGIN,
              right: MARGIN,
              bottom: MARGIN,
              left: MARGIN,
            },
          },
        },
        children,
      },
    ],
  });

  return Packer.toBuffer(doc);
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------

export async function buildMinutesModeDocx(args: BuildMinutesModeDocxArgs): Promise<Buffer> {
  const timeZone = resolveTimeZone(args.timeZone);
  const style = args.style ?? "outline";
  const motionStyle = args.motionStyle ?? DEFAULT_MOTION_STYLE;
  const children: FlowChild[] = [];

  // Same text as the paper editor's letterhead (district, title, date,
  // location), laid out the way the agenda packet lays out its own header.
  children.push(...letterhead(args));

  // Every block — a section title, a paragraph of notes, a list, a table, a
  // motion — is followed by one blank line, and nothing else separates them.
  for (const section of args.sections) {
    const sectionNotes = sectionNotesParagraphs(section);
    // Section-level recommended action — only when a vote/result was captured.
    const sectionMotion = motionParagraphs(section, args.memberNames, args.meetingDate, timeZone, motionStyle);
    if (section.items.length === 0 && sectionNotes.length === 0 && sectionMotion.length === 0) continue;
    children.push(sectionHeading(section.title, style), blankLine());
    children.push(...sectionNotes);
    if (sectionMotion.length > 0) children.push(...sectionMotion, blankLine());
    for (const item of section.items) {
      children.push(...itemParagraphs(item, args.memberNames, args.meetingDate, timeZone, style, motionStyle));
    }
  }
  // The last block's blank line has nothing after it to separate.
  while (blankLines.has(children[children.length - 1] as Paragraph)) children.pop();

  return packMinutes(`${args.meetingTitle} — Minutes`, "Meeting minutes (Minutes Mode)", children);
}

interface BuildFinalizedMinutesDocxArgs {
  letterhead: MinutesLetterhead;
  /** The finalized document's HTML — `minutesFinalized.html`. */
  html: string;
  logoBytes?: Uint8Array;
  headerLayout?: MinutesHeaderLayout;
  headerSize?: MinutesSize;
}

/**
 * The .docx of minutes finalized in BoardDrive: the agenda packet's header
 * over the document the secretary edited, rendered in rich mode (see
 * WalkMode) so its headings, underline and alignment survive.
 */
export async function buildFinalizedMinutesDocx(args: BuildFinalizedMinutesDocxArgs): Promise<Buffer> {
  const head = args.letterhead;
  const children: FlowChild[] = [
    ...letterheadBlock({
      title: head.title,
      districtName: head.districtName,
      logoBytes: args.logoBytes,
      layout: args.headerLayout,
      size: args.headerSize,
      lines: [
        { text: head.dateLine, bold: true },
        { text: head.timeLine },
        { text: head.locationLine },
      ],
    }),
    // The document is what the editor shows: a blank line typed there is a
    // blank line here. (Only the generated starting text is tidied, upstream.)
    ...htmlToParagraphs(args.html, null, undefined, RICH),
  ];
  return packMinutes(head.title, "Meeting minutes (finalized)", children);
}
