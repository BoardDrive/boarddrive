/**
 * find_in_document — answer a caller's question from inside one attachment,
 * on demand. Nothing is indexed ahead of time: most attachments are never
 * asked about, so the work happens only when someone does.
 *
 *   1. Read the PDF's text layer page by page (no OCR — a caller cannot wait
 *      on Document AI, so a scan gets "that one is a scanned document") and
 *      redact every page.
 *   2. A short document (most of them) goes to the voice model whole, with
 *      page markers: it can read five pages itself and cite the one it used.
 *   3. A longer one has every page checked by a decision model
 *      (`aiModelDecision`, default Jev) — one yes/no per page, in parallel
 *      batches — and only the pages likely to answer go back. When no page
 *      scores well the agent says the document doesn't cover it. If the
 *      decision model is unavailable, keyword overlap picks, flagged as such.
 *
 * The reading and page picking are shared with "Ask this document"
 * (src/ee/documents/document-pages.ts).
 *
 * Gates are the briefing's (see briefing.ts): the attachment must be on an
 * item the caller's agenda includes, and the uploader must have consented to
 * AI — `searchable` carries both. The agenda is reloaded per tool call, so
 * consent withdrawn mid-call stops the next search.
 */
import { recordAiSend } from "@/lib/ai-privacy";
import { runWithAiUsageContext } from "@/lib/ai-usage-context";
import { fitsWhole, loadRedactedPages, MAX_PAGES, pickPages } from "@/ee/documents/document-pages";
import { findAgendaItem, scoreMatch, type BriefingAgenda } from "./briefing";

type Args = { item?: unknown; file?: unknown; question?: unknown };

const result = (value: Record<string, unknown>) => JSON.stringify(value);

/**
 * Run find_in_document for one call. Returns the JSON string the realtime model
 * receives; failures come back as something it can say, never a throw.
 */
export async function findInDocument(args: {
  tenantId: string;
  meetingId: string;
  callerUserId: string;
  agenda: BriefingAgenda;
  rawArgs: string;
}): Promise<string> {
  let parsed: Args = {};
  try {
    const value = args.rawArgs ? JSON.parse(args.rawArgs) : {};
    if (value && typeof value === "object") parsed = value as Args;
  } catch {
    return result({ error: "Arguments were not valid JSON." });
  }
  const itemQuery = typeof parsed.item === "string" ? parsed.item : "";
  const fileQuery = typeof parsed.file === "string" ? parsed.file : "";
  const question = typeof parsed.question === "string" ? parsed.question.trim().slice(0, 500) : "";
  if (!itemQuery || !question) return result({ error: "Pass the item and the caller's question." });

  const item = findAgendaItem(args.agenda, itemQuery);
  if (!item) return result({ error: `No agenda item matches "${itemQuery}".` });
  const attachment = pickAttachment(item.attachments, fileQuery);
  if (!attachment) {
    return result({
      error: fileQuery
        ? `Item ${item.ref} has no attachment matching "${fileQuery}".`
        : `Item ${item.ref} has more than one attachment; say which file.`,
    });
  }
  if (!attachment.searchable) {
    return result({
      found: false,
      file: attachment.fileName,
      note: "This file can't be searched on a call (not a PDF, or the uploader did not allow AI to read it). Point them to the board packet.",
    });
  }

  try {
    return await runWithAiUsageContext({ tenantId: args.tenantId, trigger: "request" }, () =>
      searchAttachment({ ...args, itemId: item.id, attachmentId: attachment.id, fileName: attachment.fileName, question })
    );
  } catch (err) {
    console.error(
      "[voice/document-search] search failed:",
      err instanceof Error ? err.message : err
    );
    return result({ error: "That document couldn't be read just now. Apologize briefly and point them to the board packet." });
  }
}

function pickAttachment<T extends { fileName: string }>(list: T[], fileQuery: string): T | null {
  if (list.length === 1 && !fileQuery) return list[0];
  if (!fileQuery) return null;
  const exact = list.find((a) => a.fileName.toLowerCase() === fileQuery.toLowerCase());
  if (exact) return exact;
  let best: T | null = null;
  let bestScore = 0;
  for (const a of list) {
    const score = scoreMatch(fileQuery, a.fileName.replace(/[._-]+/g, " "));
    if (score > bestScore) {
      best = a;
      bestScore = score;
    }
  }
  return best ?? (list.length === 1 ? list[0] : null);
}

async function searchAttachment(args: {
  tenantId: string;
  meetingId: string;
  callerUserId: string;
  itemId: string;
  attachmentId: string;
  fileName: string;
  question: string;
}): Promise<string> {
  const { pages, totalPages } = await loadRedactedPages(args.tenantId, args.attachmentId);
  if (pages.length === 0) {
    return result({
      found: false,
      file: args.fileName,
      note: "This is a scanned document with no readable text, so it can't be searched on a call. Point them to the board packet.",
    });
  }
  const truncated = totalPages > MAX_PAGES;
  const partial = truncated ? { searched: `the first ${MAX_PAGES} of ${totalPages} pages` } : {};

  // Page text is about to reach a model: record it the way every other agenda
  // disclosure is recorded, before the send.
  await recordAiSend({
    meetingId: args.meetingId,
    agendaItemId: args.itemId,
    actorUserId: args.callerUserId,
    detail: `Phone briefing: read pages of "${args.fileName}" for a caller's question`,
    tenantId: args.tenantId,
  });

  // Short enough to read whole: let the voice model find the answer itself.
  if (fitsWhole({ at: 0, pages, totalPages })) {
    return result({
      found: true,
      file: args.fileName,
      wholeDocument: true,
      note: "This is the whole document. Answer from it and say the page; if it doesn't answer the question, say so.",
      pages: pages.map((p) => ({ page: p.num, text: p.text })),
    });
  }

  const picked = await pickPages({
    question: args.question,
    fileName: args.fileName,
    pages,
    feature: "phone-document-search",
  });

  if (picked.pages.length === 0) {
    return result({
      found: false,
      file: args.fileName,
      ...partial,
      note: "No page of the document seems to answer that. Say so rather than guessing, and point them to the board packet.",
    });
  }
  return result({
    found: true,
    file: args.fileName,
    ...partial,
    ...(picked.byKeywords ? { note: "Matched by keywords only; check the pages actually answer it." } : {}),
    pages: picked.pages.map((p) => ({ page: p.num, text: p.text })),
  });
}
