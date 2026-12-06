/**
 * Turn a meeting's draft minutes into the one document "Finalize" hands over,
 * and read that document back as text.
 *
 * The input is `buildMinutesDocxArgs` — the same assembly the Word download
 * and the Google export print from — and the walk below follows
 * `buildMinutesModeDocx` rule for rule: the same sections skipped, the same
 * "<title>: " lead on an item's first paragraph, the motion as the lines
 * `motionSentenceRuns` builds. So the finalized document starts out saying
 * exactly what the .docx would have said, spaced the same way: one text size
 * (section titles are bold, not bigger) and a blank line — an empty paragraph
 * the secretary can see and delete — after every block.
 *
 * The AI review reads a finalized document the way it reads an exported
 * Google Doc — as plain text, closed session included — and
 * `finalizedHtmlToText` is what turns the HTML into those lines.
 */
import { parseDocument } from "htmlparser2";
import type { ChildNode } from "domhandler";
import render from "dom-serializer";
import {
  DEFAULT_MOTION_STYLE,
  hasAnyMotionData,
  motionSentenceRuns,
  runsToLines,
  type MotionStyle,
} from "@/lib/minutes-sentence";
import { resolveNotes } from "@/lib/minutes-notes";
import { resolveTimeZone } from "@/lib/time-zones";
import { sanitizeRichTextForStorage } from "@/lib/sanitize-description";
import { splitTitle } from "@/lib/agenda-titles";
import type { MinutesDocxArgs } from "./docx-args";

type Style = "outline" | "narrative";
type Section = MinutesDocxArgs["sections"][number];
type Item = Section["items"][number];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function hasHtmlText(html: string): boolean {
  return html.replace(/<[^>]+>/g, "").trim().length > 0;
}

const EMPTY_INLINE = String.raw`(?:\s|&nbsp;|&#160;|<br\s*/?>)*`;
const EMPTY_BLOCK = new RegExp(String.raw`<(p|h[1-6])(?:\s[^>]*)?>${EMPTY_INLINE}</\1>`, "gi");
const EMPTY_ITEM = new RegExp(String.raw`<li(?:\s[^>]*)?>${EMPTY_INLINE}</li>`, "gi");
const EMPTY_LIST = /<(ul|ol)(?:\s[^>]*)?>\s*<\/\1>/gi;
const LEADING_BREAKS = /(<(?:p|h[1-6]|li)(?:\s[^>]*)?>)(?:\s|<br\s*\/?>)+/gi;
const TRAILING_BREAKS = /(?:\s|<br\s*\/?>)+(<\/(?:p|h[1-6]|li)>)/gi;

/**
 * Drop the blank lines a draft picks up — an Enter at the end of a field
 * leaves an empty paragraph, a Shift+Enter a trailing break — which in one
 * continuous document read as gaps nobody meant. Repeated because removing
 * an empty paragraph can empty the list item around it.
 */
export function stripEmptyBlocks(html: string): string {
  let out = html;
  for (;;) {
    const next = out
      .replace(LEADING_BREAKS, "$1")
      .replace(TRAILING_BREAKS, "$1")
      .replace(EMPTY_BLOCK, "")
      .replace(EMPTY_ITEM, "")
      .replace(EMPTY_LIST, "");
    if (next === out) return out.trim();
    out = next;
  }
}

/** A title as the chosen style prints it — same rule as the .docx. */
export function styledMinutesTitle(title: string, style: Style): string {
  return style === "narrative" ? splitTitle(title).name : title;
}

/**
 * The motion, one paragraph per line (how many, and what each says, is the
 * district's motion style) so it takes the document's ordinary paragraph spacing rather than
 * sitting as one tight block of hard breaks among spaced paragraphs.
 */
function motionHtml(
  data: Section | Item,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string,
  motionStyle: MotionStyle
): string {
  const lines = runsToLines(motionSentenceRuns(data, memberNames, meetingDate, timeZone, motionStyle));
  if (lines.length === 0) return "";
  return lines
    .map(
      (line) =>
        `<p>${line
          .map((r) => (r.bold ? `<strong>${escapeHtml(r.text)}</strong>` : escapeHtml(r.text)))
          .join("")}</p>`
    )
    .join("");
}

/** The blank line after each block. */
const BLANK = "<p></p>";

/** A bold title on a line of its own. */
function titleParagraph(title: string): string {
  return `<p><strong>${escapeHtml(title)}</strong></p>`;
}

/** Each top-level block of `html`, serialized on its own. */
function topLevelBlocks(html: string): string[] {
  const doc = parseDocument(html, { decodeEntities: true });
  return (doc.children as ChildNode[])
    .filter((n) => n.type !== "text" || n.data.trim() !== "")
    .map((n) => render(n));
}

/** Blocks, each followed by a blank line. */
function spaced(blocks: string[]): string {
  return blocks.map((b) => b + BLANK).join("");
}

/**
 * An item's notes as spaced blocks, with its bold "<title>: " lead run into
 * the first paragraph, the way the .docx does. When the notes open on
 * something that is not a paragraph (a list, a table) the lead becomes a
 * paragraph of its own above it, kept together with that block.
 */
function notesWithLead(notesHtml: string, lead: string): string {
  const leadHtml = `<strong>${escapeHtml(lead)}:</strong> `;
  const [first, ...rest] = topLevelBlocks(notesHtml.trim());
  const open = first.match(/^<p(\s[^>]*)?>/i);
  const head = open
    ? `${open[0]}${leadHtml}${first.slice(open[0].length)}`
    : `<p>${leadHtml.trimEnd()}</p>${first}`;
  return spaced([head, ...rest]);
}

function itemHtml(
  item: Item,
  memberNames: Record<string, string>,
  meetingDate: string,
  timeZone: string,
  style: Style,
  motionStyle: MotionStyle
): string {
  const title = styledMinutesTitle(item.title, style);
  // Written notes win, even written-to-empty — see resolveNotes.
  const resolved = stripEmptyBlocks(resolveNotes(item.notesHtml, item.descriptionHtml));
  const notes = hasHtmlText(resolved) ? resolved : "";
  // No notes: nothing follows the title on its line, so no colon.
  const out = [notes ? notesWithLead(notes, title) : titleParagraph(title) + BLANK];
  if (hasAnyMotionData(item)) out.push(motionHtml(item, memberNames, meetingDate, timeZone, motionStyle) + BLANK);
  return out.join("");
}

/** The finalized document's body, with no letterhead — that is page chrome. */
export function buildFinalizedMinutesHtml(args: MinutesDocxArgs): string {
  const timeZone = resolveTimeZone(args.timeZone);
  const style = args.style ?? "outline";
  const motionStyle = args.motionStyle ?? DEFAULT_MOTION_STYLE;
  const parts: string[] = [];

  for (const section of args.sections) {
    const resolvedNotes = stripEmptyBlocks(resolveNotes(section.notesHtml, section.descriptionHtml));
    const sectionNotes = hasHtmlText(resolvedNotes) ? resolvedNotes : "";
    const sectionMotion = motionHtml(section, args.memberNames, args.meetingDate, timeZone, motionStyle);
    // The .docx's skip rule: nothing under it, nothing to print.
    if (section.items.length === 0 && !sectionNotes && !sectionMotion) continue;

    parts.push(titleParagraph(styledMinutesTitle(section.title, style)) + BLANK);
    if (sectionNotes) parts.push(spaced(topLevelBlocks(sectionNotes)));
    if (sectionMotion) parts.push(sectionMotion + BLANK);
    for (const item of section.items) {
      parts.push(itemHtml(item, args.memberNames, args.meetingDate, timeZone, style, motionStyle));
    }
  }

  // The notes were sanitized on their way into their own rows; this pass is
  // for the assembled whole, which is a new stored value in its own right.
  // Their own empty lines went above (stripEmptyBlocks); the blank lines left
  // are the ones placed here, less the last, which separates nothing.
  let html = sanitizeRichTextForStorage(parts.join(""));
  while (html.endsWith(BLANK)) html = html.slice(0, -BLANK.length);
  return html;
}

const BLOCK_TAGS = new Set([
  "p", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "table", "ul", "ol",
  "blockquote", "pre", "div",
]);

/**
 * The document as plain text, one line per block — the shape Google's
 * `text/plain` export gives an exported Doc, which is what the AI minutes
 * review reads. Blank lines are dropped.
 */
export function finalizedHtmlToText(html: string): string {
  const doc = parseDocument(html || "", { decodeEntities: true });
  const lines: string[] = [];
  let current = "";

  const breakLine = () => {
    if (current.trim()) lines.push(current.replace(/\s+/g, " ").trim());
    current = "";
  };

  const walk = (nodes: ChildNode[]) => {
    for (const node of nodes) {
      if (node.type === "text") {
        current += node.data;
        continue;
      }
      if (node.type !== "tag") continue;
      const tag = node.name.toLowerCase();
      if (tag === "br") {
        breakLine();
        continue;
      }
      if (tag === "td" || tag === "th") {
        if (current.trim()) current += " | ";
        walk(node.children);
        continue;
      }
      const block = BLOCK_TAGS.has(tag);
      if (block) breakLine();
      walk(node.children);
      if (block) breakLine();
    }
  };

  walk(doc.children as ChildNode[]);
  breakLine();
  return lines.join("\n");
}
