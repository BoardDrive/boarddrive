/**
 * Split an answer into paragraphs and bullet lists for rendering.
 *
 * The answer prompt asks for a lead sentence plus a few short bullets, each on
 * its own `- ` line. This turns that one piece of structure into blocks the
 * chat bubble can render as a real list.
 *
 * Deliberately NOT a markdown parser. The prompt permits exactly one construct,
 * so one rule covers it, and anything else the model emits stays literal text
 * rather than being interpreted — which keeps a stray asterisk in quoted policy
 * language from silently becoming emphasis.
 *
 * Pure and client-safe: no I/O, no React.
 */

export type AnswerBlock =
  | { type: "p"; text: string }
  | { type: "ul"; items: string[] };

/**
 * Leading bullet marker on a line: "- ", "• ", or "* ".
 *
 * The `$` alternative matches a marker with nothing after it. Such a line is
 * dropped below — without it, a stray "-" would be treated as prose and glued
 * onto the previous paragraph, ending a sentence with a dangling hyphen.
 */
const BULLET_RE = /^[-•*](?:\s+|$)/;

export function parseAnswerBlocks(text: string): AnswerBlock[] {
  const blocks: AnswerBlock[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    const last = blocks[blocks.length - 1];

    if (BULLET_RE.test(trimmed)) {
      const item = trimmed.replace(BULLET_RE, "").trim();
      // Skip a marker with nothing after it rather than rendering an empty li.
      if (!item) continue;
      if (last?.type === "ul") last.items.push(item);
      else blocks.push({ type: "ul", items: [item] });
      continue;
    }

    // A hard-wrapped sentence continues the paragraph it belongs to. A line
    // after a list starts a new paragraph instead of joining the last bullet —
    // trailing prose is a closing remark, not part of the item above it.
    if (last?.type === "p") last.text += ` ${trimmed}`;
    else blocks.push({ type: "p", text: trimmed });
  }

  return blocks;
}
