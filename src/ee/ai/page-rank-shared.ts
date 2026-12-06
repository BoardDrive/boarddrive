/**
 * Request and response shapes for asking a decision model (TypeSafe AI's Jev,
 * through the AI Gateway's TypeSafe endpoint) which pages of one document
 * answer a question — the phone briefing's `find_in_document` tool, for a
 * document too long to hand the voice model whole.
 *
 * Every page gets its own yes/no question ("does this page answer it?"), all
 * answered in parallel. That gives each page an independent, calibrated
 * probability, so "the document doesn't cover this" is simply every page
 * scoring low — no separate "none of these" option to trust.
 *
 * Wire format, as the gateway accepts it: a yes/no question is `type: "noul"`
 * (the gateway rejects "boolean" with error 7003) and its answer is read from
 * `answers.<id>.noul`, a probability from 0 to 1.
 *
 * Size: Jev takes about 32k tokens for the state plus the longest question and
 * 64k for the state plus every question, so pages go in batches (see
 * PAGES_PER_REQUEST) and each page's text is capped by the caller.
 *
 * Page text arrives here already redacted. Pure data in, pure data out — the
 * calls themselves live in openai-compat.ts.
 */

/** ~1k tokens a page at the caller's cap → ~20k per request, well under 64k. */
const PAGES_PER_REQUEST = 20;

export interface PageCheckContext {
  question: string;
  fileName: string;
  /** Pages to check, already redacted and capped. */
  pages: { num: number; text: string }[];
}

const pageKey = (num: number) => `p${num}`;

/** Body for one `POST /typesafe/v1/systemone`, minus `model` and the gateway options. */
export function buildPageCheckRequest(ctx: PageCheckContext): {
  state: { question: string; document: string };
  questions: Record<string, { type: "noul"; instructions: string }>;
} {
  const questions: Record<string, { type: "noul"; instructions: string }> = {};
  for (const p of ctx.pages) {
    questions[pageKey(p.num)] = {
      type: "noul",
      instructions:
        `Does this page of the document answer the school board member's question? ` +
        `Say yes only if the page itself contains the answer, not just the topic.\n\n` +
        `Page ${p.num}:\n${p.text}`,
    };
  }
  return { state: { question: ctx.question, document: ctx.fileName }, questions };
}

/** Split pages into request-sized batches, in order. */
export function batchPages<T>(pages: T[]): T[][] {
  const batches: T[][] = [];
  for (let i = 0; i < pages.length; i += PAGES_PER_REQUEST) {
    batches.push(pages.slice(i, i + PAGES_PER_REQUEST));
  }
  return batches;
}

/**
 * Page number → probability that the page answers the question, for the pages
 * that were asked about. Null when the response carries none of them. Keys
 * that were not asked about are ignored, so a malformed response cannot point
 * at a page the caller did not send.
 */
export function parsePageCheckResponse(raw: unknown, asked: number[]): Map<number, number> | null {
  const answers = (raw as { answers?: Record<string, unknown> } | null)?.answers;
  if (!answers || typeof answers !== "object") return null;
  const scores = new Map<number, number>();
  for (const num of asked) {
    const answer = answers[pageKey(num)] as { noul?: unknown; probability?: unknown } | undefined;
    // `noul` is the documented field; `probability` is what the gateway's
    // "boolean" naming would suggest, accepted in case the shape converges.
    const p = typeof answer?.noul === "number" ? answer.noul : answer?.probability;
    if (typeof p === "number" && Number.isFinite(p)) scores.set(num, p);
  }
  return scores.size > 0 ? scores : null;
}
