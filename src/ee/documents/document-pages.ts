/**
 * One attachment's pages, read on demand, redacted, and narrowed to the ones
 * that answer a question.
 *
 * Shared by the two features that answer a person's question from inside one
 * file: the phone briefing's find_in_document tool (src/ee/voice/
 * document-search.ts) and "Ask this document" in the file viewer
 * (./ask-document.ts). Nothing is indexed ahead of time: most attachments are
 * never asked about, so the work happens only when someone does.
 *
 *   1. Read the PDF's text layer page by page (no OCR — nobody waits on
 *      Document AI mid-question, and a scan is said to be one) and redact
 *      every page before anything else touches it.
 *   2. A short document goes to the answering model whole, with page markers.
 *   3. A longer one has every page checked by a decision model
 *      (`aiModelDecision`, default Jev) — one yes/no per page, in parallel
 *      batches — and only the pages likely to answer go on. When no page scores
 *      well the caller says the document doesn't cover it. If the decision
 *      model is unavailable, keyword overlap picks, flagged as such.
 *
 * Callers own the gates (consent, who may read the file) and the disclosure
 * record; this module only reads and picks.
 */
import { eq } from "drizzle-orm";
import { getTenantDb } from "@/lib/db/tenant-db";
import { attachments as attachmentsTable } from "@/lib/db/schema";
import { fileRef } from "@/lib/storage/file-ref";
import { getFileBuffer } from "@/lib/storage/files";
import { redactPii } from "@/lib/privacy/redact";
import { checkDocumentPages } from "@/ee/ai";
import type { AiFeature } from "@/ee/ai/reporting-tags";
import { extractPdfPageTexts, PAGE_MARKER_RE } from "@/ee/policies/pdf-pages";
import { scoreMatch } from "@/ee/voice/briefing";

/**
 * Pages read from one file. Every page is redacted before anything else, at
 * roughly 1.5s per 40 dense pages, so this bounds the first question about a
 * long packet to a few seconds.
 */
export const MAX_PAGES = 100;
/** A document this short (about five or six pages) goes to the model whole. */
const WHOLE_DOCUMENT_CHARS = 16_000;
/** Per-page text checked by the decision model and passed on. */
const PAGE_CHARS = 3_500;
/** Pages passed on from a long document. */
const MAX_RESULT_PAGES = 3;
/** A page is passed on only when it more likely than not answers the question. */
const MIN_PAGE_P = 0.5;
/** Below this much text a page is blank (or an image). */
const MIN_PAGE_CHARS = 20;

/**
 * Redacted pages, briefly, in this instance: a follow-up about the same
 * contract should not pay for the download, parse and redaction again. Only
 * redacted text is kept.
 */
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX = 4;

export interface DocumentPage {
  num: number;
  text: string;
}

interface PageSet {
  at: number;
  /** Readable pages only, redacted. Blank and image-only pages are left out. */
  pages: DocumentPage[];
  /** Pages in the file, read or not. */
  totalPages: number;
}

const pageCache = new Map<string, PageSet>();

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** The document's readable pages, redacted — from the cache when fresh. */
export async function loadRedactedPages(tenantId: string, attachmentId: string): Promise<PageSet> {
  const key = `${tenantId}:${attachmentId}`;
  const cached = pageCache.get(key);
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return cached;

  const db = await getTenantDb(tenantId);
  const row = await db.query.attachments.findFirst({ where: eq(attachmentsTable.id, attachmentId) });
  const ref = row ? fileRef(row) : null;
  if (ref?.kind !== "drive" && ref?.kind !== "hosted") throw new Error("attachment has no stored bytes");
  const buffer = await getFileBuffer(ref, tenantId);
  const { pages, totalPages } = await extractPdfPageTexts(buffer, MAX_PAGES);

  const readable = pages
    .filter((p) => p.text.replace(/\s/g, "").length >= MIN_PAGE_CHARS)
    .map((p) => ({ num: p.num, text: clip(p.text, PAGE_CHARS) }));
  const entry = {
    at: Date.now(),
    // The roster for the name pass comes from the caller's context (the
    // request, or runWithAiUsageContext on a webhook), as for every redaction.
    pages: readable.length ? await redactPages(readable) : [],
    totalPages,
  };
  pageCache.set(key, entry);
  while (pageCache.size > CACHE_MAX) pageCache.delete(pageCache.keys().next().value!);
  return entry;
}

/**
 * Redact the pages in one pass (one roster load) and split them back apart.
 * redactPii fails closed; a split that no longer lines up fails closed too.
 */
export async function redactPages(pages: DocumentPage[], tenantId?: string): Promise<DocumentPage[]> {
  const joined = pages.map((p) => `--- PAGE ${p.num} ---\n${p.text}`).join("\n\n");
  const redacted = await redactPii(joined, tenantId);
  const re = new RegExp(PAGE_MARKER_RE.source, "g");
  const marks = [...redacted.matchAll(re)];
  if (marks.length !== pages.length || marks.some((m, i) => Number(m[1]) !== pages[i].num)) {
    throw new Error("page markers did not survive redaction");
  }
  return marks.map((m, i) => ({
    num: pages[i].num,
    text: redacted.slice(m.index! + m[0].length, marks[i + 1]?.index ?? redacted.length).trim(),
  }));
}

/** Short enough for the answering model to read the whole thing. */
export function fitsWhole(set: PageSet): boolean {
  return (
    set.totalPages <= MAX_PAGES && set.pages.reduce((n, p) => n + p.text.length, 0) <= WHOLE_DOCUMENT_CHARS
  );
}

/**
 * Pages to pass on from the decision model's per-page scores: those more
 * likely than not to answer the question, best first, at most
 * MAX_RESULT_PAGES. Empty when none clears the bar — the document doesn't
 * cover it.
 */
export function choosePages(scores: Map<number, number>): number[] {
  return [...scores]
    .filter(([, p]) => p >= MIN_PAGE_P)
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .slice(0, MAX_RESULT_PAGES)
    .map(([num]) => num);
}

/**
 * The pages of a long document most likely to answer `question`, best first,
 * and whether they were picked by the decision model or (it being unavailable)
 * by keywords. Page text must already be redacted.
 */
export async function pickPages(args: {
  question: string;
  fileName: string;
  pages: DocumentPage[];
  feature: AiFeature;
}): Promise<{ pages: DocumentPage[]; byKeywords: boolean }> {
  const scores = await checkDocumentPages(
    { question: args.question, fileName: args.fileName, pages: args.pages },
    args.feature
  );
  const chosen = scores ? choosePages(scores) : keywordPages(args.pages, args.question);
  const byNum = new Map(args.pages.map((p) => [p.num, p]));
  return {
    pages: chosen.map((num) => byNum.get(num)).filter((p): p is DocumentPage => !!p),
    byKeywords: !scores,
  };
}

/** Fallback when the decision model is unavailable: the best keyword pages. */
function keywordPages(pages: DocumentPage[], question: string): number[] {
  return pages
    .map((p) => ({ num: p.num, score: scoreMatch(question, p.text) }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((p) => p.num);
}
