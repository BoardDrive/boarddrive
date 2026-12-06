/**
 * "Ask this document" — answer a person's question about one attachment, from
 * that attachment's pages and nothing else.
 *
 * The route (src/app/api/attachments/[attachmentId]/ask) owns every gate: the
 * capability, the per-person list, the viewer's access to the file, the
 * uploader's AI consent, the daily allowance. By the time this runs the
 * question is allowed; this module reads, picks, records and asks.
 *
 * What leaves, and to whom:
 *   - Redacted page text, to the decision model (page picking, long documents
 *     only) and to the general model (the answer). Both through the gateway
 *     with zero retention. One disclosure row per question, written BEFORE the
 *     first send and stamped with the models it reached.
 *   - The person's question and their own earlier turns, as typed. Typed text
 *     is sent as typed, as on every "no stored output" surface.
 *   - Nothing is stored: not the question, not the answer.
 */
import { recordAiSend, stampAiSend } from "@/lib/ai-privacy";
import { answerDocumentQuestion } from "@/ee/ai";
import { trackAiDispatch } from "@/ee/ai/dispatch";
import type { DocumentChatTurn } from "@/ee/ai/document-chat-shared";
import { fitsWhole, loadRedactedPages, MAX_PAGES, pickPages } from "./document-pages";

interface DocumentAskStatus {
  /** Pages in the file. */
  totalPages: number;
  /** Pages with readable text. Zero means a scan. */
  readablePages: number;
  /** Only the first MAX_PAGES are read. */
  truncated: boolean;
}

/**
 * Read (and cache) the file's pages so the Ask tab can say what it can answer
 * from — and so the first question does not pay for the parse. Sends nothing.
 */
export async function documentAskStatus(tenantId: string, attachmentId: string): Promise<DocumentAskStatus> {
  const set = await loadRedactedPages(tenantId, attachmentId);
  return {
    totalPages: set.totalPages,
    readablePages: set.pages.length,
    truncated: set.totalPages > MAX_PAGES,
  };
}

type DocumentAskResult =
  | {
      ok: true;
      answer: string;
      /** Pages the answer cites, each one the model was shown. */
      pages: number[];
      /** Picked by keyword overlap because the decision model was unavailable. */
      byKeywords: boolean;
    }
  | { ok: false; reason: "no-text" | "failed" };

/** Said without a model call when no page of a long document fits the question. */
const NOT_FOUND_ANSWER =
  "I couldn't find anything about that in this document. Try asking with words the document would use.";

export async function askDocument(args: {
  tenantId: string;
  attachmentId: string;
  fileName: string;
  meetingId: string;
  agendaItemId: string;
  actorUserId: string;
  /** Private itself or under a private item or section — named in the record. */
  boardOnly: boolean;
  question: string;
  history: DocumentChatTurn[];
}): Promise<DocumentAskResult> {
  const set = await loadRedactedPages(args.tenantId, args.attachmentId);
  if (set.pages.length === 0) return { ok: false, reason: "no-text" };

  // Recorded before the first send — the page check is already a send.
  const disclosureId = await recordAiSend({
    meetingId: args.meetingId,
    agendaItemId: args.agendaItemId,
    actorUserId: args.actorUserId,
    detail: `Ask this document: read pages of "${args.fileName}"${args.boardOnly ? " (board-only file)" : ""} for a question`,
    tenantId: args.tenantId,
  });

  return trackAiDispatch(
    async (): Promise<DocumentAskResult> => {
      const whole = fitsWhole(set);
      let pages = set.pages;
      let byKeywords = false;
      if (!whole) {
        const pick = (question: string) =>
          pickPages({ question, fileName: args.fileName, pages: set.pages, feature: "document-chat" });
        let picked = await pick(args.question);
        // A follow-up ("and when does that start?") often names no subject of
        // its own, so when it finds nothing the previous question rides along.
        // Only then: joined every time, a new subject was searched for as the
        // old one and came back with the old one's pages.
        const lastQuestion = [...args.history].reverse().find((t) => t.role === "user")?.content;
        if (picked.pages.length === 0 && lastQuestion) {
          picked = await pick(`${lastQuestion}\n${args.question}`);
        }
        if (picked.pages.length === 0) {
          return { ok: true, answer: NOT_FOUND_ANSWER, pages: [], byKeywords: picked.byKeywords };
        }
        pages = picked.pages;
        byKeywords = picked.byKeywords;
      }

      const answer = await answerDocumentQuestion({
        fileName: args.fileName,
        question: args.question,
        history: args.history,
        pages,
        totalPages: set.totalPages,
        wholeDocument: whole,
      });
      if (!answer) return { ok: false, reason: "failed" };
      return { ok: true, answer: answer.answer, pages: answer.pages, byKeywords };
    },
    (dispatch) => stampAiSend(disclosureId, dispatch, args.tenantId)
  );
}
