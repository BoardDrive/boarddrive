import { redactPii } from "@/lib/privacy/redact";

/**
 * What a board-facing AI tool is told about an agenda item.
 *
 * Every tool whose output the board reads — the item summary, the podcast, the
 * phone briefing — builds its view of an item here, so they cannot drift apart
 * again (they had: one sent the Private note, another sent private
 * attachments unfiltered, a third redacted file names and nothing else). The
 * rules, in one place:
 *
 *   - Everything free-text is redacted (`redactPii`): title, description,
 *     recommended action, the Private note, the board summary, and every
 *     attachment's name, description and summary. Board and staff names survive
 *     through the tenant roster allow-list; other people do not.
 *   - The Private note is included. It is written for the board and admins.
 *   - Attachments are included whether or not they are private — the board can
 *     open them in the app (`canViewPrivateAttachment`). An attachment's
 *     *summary* still requires the uploader's `aiConsent`, checked here rather
 *     than trusted from the fact that a summary exists.
 *   - Rich text is reduced to plain text.
 *
 * What this does NOT decide: which items or sections a tool may see. Private
 * sections and private items are removed by `ai-privacy.ts` before a caller
 * gets this far, and that boundary is unchanged.
 *
 * `redactPii` fails closed and throws. Nothing here catches it: a tool that
 * cannot redact must not send.
 *
 * Lives outside `src/ee/` for the reason `src/lib/privacy/` does: it is the
 * privacy control, and the control is not the licensed half.
 */

export interface BoardAttachmentInput {
  fileName: string;
  description: string | null;
  aiSummary: string | null;
  aiConsent: boolean;
  // `isPrivate` is deliberately not a field. Board tools do not filter on it.
}

export interface BoardItemInput {
  title: string;
  description: string | null;
  recommendedAction: string | null;
  /** The Private note (`agendaItems.aiSummary`). Omit where the tool is writing it. */
  privateNote?: string | null;
  /** The AI board summary (`agendaItems.itemSummary`). Omit where the tool is writing it. */
  boardSummary?: string | null;
  attachments: BoardAttachmentInput[];
}

/** Redacted plain text; an empty string means "nothing to say". */
export interface BoardItemContext {
  title: string;
  description: string;
  recommendedAction: string;
  privateNote: string;
  boardSummary: string;
  attachments: { fileName: string; description: string; summary: string }[];
}

/** Label the model sees on the Private note — background, not something to quote. */
export const STAFF_NOTE_LABEL = "Staff note (background prepared for the board; paraphrase, do not quote)";

/** TipTap/HTML → plain text, keeping paragraph and list breaks readable. */
export function htmlToPlainText(html: string | null | undefined): string {
  if (!html) return "";
  return html
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// U+241E (SYMBOL FOR RECORD SEPARATOR): visible, and nothing the redactor's
// patterns or name pass would touch or merge with a neighbour.
const SEPARATOR = "\n␞\n";

/**
 * Redact several strings with one pass. One call per item rather than one per
 * field keeps a 40-item meeting from making hundreds of detector round trips.
 * It is also how a tool redacts the titles that frame its items (the meeting's,
 * each section's), which are free text too. If the redactor changes the
 * separator (it should not), fall back to one call each rather than misalign
 * fields.
 */
export async function redactBoardTexts(
  parts: string[],
  tenantId?: string | null
): Promise<string[]> {
  if (parts.every((p) => !p)) return parts;
  const redacted = await redactPii(parts.join(SEPARATOR), tenantId);
  const split = redacted.split(SEPARATOR);
  if (split.length === parts.length) return split.map((s) => s.trim());
  return Promise.all(parts.map((p) => (p ? redactPii(p, tenantId) : p)));
}

export async function redactBoardItem(
  input: BoardItemInput,
  tenantId?: string | null
): Promise<BoardItemContext> {
  const atts = input.attachments.map((a) => ({
    fileName: a.fileName,
    description: htmlToPlainText(a.description),
    // aiSummary is only ever written after consent; check again rather than
    // trust that invariant from here.
    summary: a.aiConsent && a.aiSummary ? htmlToPlainText(a.aiSummary) : "",
  }));

  const flat = [
    input.title,
    htmlToPlainText(input.description),
    htmlToPlainText(input.recommendedAction),
    htmlToPlainText(input.privateNote),
    htmlToPlainText(input.boardSummary),
    ...atts.flatMap((a) => [a.fileName, a.description, a.summary]),
  ];
  const out = await redactBoardTexts(flat, tenantId);

  return {
    title: out[0],
    description: out[1],
    recommendedAction: out[2],
    privateNote: out[3],
    boardSummary: out[4],
    attachments: atts.map((_, i) => ({
      fileName: out[5 + i * 3],
      description: out[6 + i * 3],
      summary: out[7 + i * 3],
    })),
  };
}

/** One attachment as prompt text: name, then whatever is known about it. */
export function attachmentLine(a: BoardItemContext["attachments"][number]): string {
  const detail = [a.description, a.summary].filter(Boolean).join(" — ");
  return detail ? `${a.fileName}: ${detail}` : `${a.fileName} (no description available)`;
}
