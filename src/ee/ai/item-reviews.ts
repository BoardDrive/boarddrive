/** The targeted item reviews: legal, contract, learning-plan and board-questions reviews. */
import OpenAI from "openai";
import { getPrompt } from "./prompts";
import type { PolicyExcerpt } from "../policies/retriever";
import { redactPii } from "@/lib/privacy/redact";
import { parseJsonResponse } from "./policy-shared";
import {
  getClient,
  getModels,
  gatewayOptions,
  logUsage,
  messageText,
} from "./gateway";

/** A legal review's result: which model wrote it, and what it wrote. */
export interface LegalReviewModelResult {
  model: string;
  text: string;
}

async function buildLegalReviewContext(
  title: string,
  description: string,
  recommendedAction: string,
  attachmentSummaries: { fileName: string; summary: string }[],
  policyExcerpts: PolicyExcerpt[]
): Promise<string> {
  let contextText = `Agenda Item: ${title}\n`;
  if (description) contextText += `Description: ${description}\n`;
  if (recommendedAction) contextText += `Recommended Action: ${recommendedAction}\n`;
  if (attachmentSummaries.length > 0) {
    contextText += `\nAttachment Summaries:\n`;
    for (const att of attachmentSummaries) {
      const safeName = await redactPii(att.fileName);
      contextText += `- ${safeName}: ${att.summary}\n`;
    }
  }
  if (policyExcerpts.length > 0) {
    contextText += `\nRelevant Board Policy Excerpts:\n`;
    for (const ex of policyExcerpts) {
      const label = ex.policy_number
        ? `${ex.policy_number}${ex.policy_title ? ` — ${ex.policy_title}` : ""}`
        : ex.document_title;
      contextText += `- [${label}] ${ex.text}\n`;
    }
  } else {
    contextText += `\n(No board policy excerpts were retrieved for this item — the district's Policy Library is either not configured or has nothing relevant indexed.)\n`;
  }
  return contextText;
}

async function generateItemLegalReviewWithModel(
  modelName: string,
  title: string,
  contextText: string,
  systemPrompt: string,
  client: OpenAI
): Promise<LegalReviewModelResult | null> {
  try {
    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model: modelName,
      max_tokens: 1024,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: contextText },
      ],
      ...(await gatewayOptions("item-legal-review", modelName)),
    });
    logUsage(`Item legal review (${title}, ${modelName})`, startMs, response.usage);

    const choice = response.choices[0];
    const text = messageText(choice?.message);
    if (!text || text === "SKIP") {
      if (!text) {
        console.error(
          `[openai-compat] Item legal review empty for "${title}" on ${modelName}. ` +
            `finish_reason=${choice?.finish_reason ?? "?"} ` +
            `usage=${JSON.stringify(response.usage ?? {})}`
        );
      }
      return null;
    }
    return { model: modelName, text };
  } catch (err) {
    console.error(`[openai-compat] Item legal review error for "${title}" on ${modelName}:`, err);
    return null;
  }
}

/**
 * Targeted "Legal" review of a single agenda item, run on the platform's
 * standard model (`aiModel`). Flags possible legal/compliance risk for a board
 * member or administrator to raise with counsel; board-only, never fed into
 * anything public-facing.
 *
 * It used to run on two models from different vendors and show both; that was
 * dropped in favour of one model setting for every general review. Reviews
 * stored in that shape still render (see targeted-review-tabs.tsx).
 *
 * `policyExcerpts` is optional and best-effort: the caller retrieves them from
 * the district's Policy Library (if any) before calling this, so the flags can
 * cite the district's own board policy language instead of the model's
 * general training knowledge. An empty array is a normal case — a district
 * with no Library, or no policy relevant to this item — and the prompt is
 * written to say so honestly rather than invent a citation.
 *
 * Null means the call failed or returned nothing usable.
 *
 * `tenantId` is required, not optional, for the same reason every durable
 * workflow step threads it explicitly: a workflow has no request headers for
 * `getPrompt()` to resolve the district from, so omitting it doesn't error —
 * it silently serves the built-in default prompt instead of the district's
 * customized one. See src/ee/workflows/podcast-script.ts for the same note.
 */
export async function generateItemLegalReview(
  title: string,
  description: string,
  recommendedAction: string,
  attachmentSummaries: { fileName: string; summary: string }[],
  policyExcerpts: PolicyExcerpt[],
  tenantId: string
): Promise<LegalReviewModelResult | null> {
  const [client, { model }, systemPrompt] = await Promise.all([
    getClient(tenantId),
    getModels(),
    getPrompt("item_legal_review", tenantId),
  ]);
  const contextText = await buildLegalReviewContext(
    title,
    description,
    recommendedAction,
    attachmentSummaries,
    policyExcerpts
  );

  return generateItemLegalReviewWithModel(model, title, contextText, systemPrompt, client);
}

/** One chunk of the flagged teacher contract, in reading order — the
 *  district's own policyChunks rows for that document, sent to the model as
 *  numbered excerpts so it can report back (via CONTRACT_META_MARKER) which
 *  ones its review actually drew on, instead of the UI having to point a
 *  citation at "the whole 80-page document". */
export interface ContractChunkInput {
  policyNumber: string | null;
  policyTitle: string | null;
  pageNumber: number;
  chunkText: string;
}

/** A contract review's result. Same shape as LegalReviewModelResult plus
 *  `citedExcerpts` — a distinct name because it names a distinct feature. */
export interface ContractReviewModelResult {
  model: string;
  text: string;
  /** 1-based indexes into the numbered excerpts this model was sent (see
   *  ContractChunkInput / formatContractExcerpts) that its review actually
   *  drew on. Empty when nothing in the contract text was relevant, or no
   *  contract was provided at all. */
  citedExcerpts: number[];
}

/**
 * Bounds how much of the flagged teacher contract's numbered excerpts are
 * handed to the model. The standard model comfortably fits a full CBA in
 * context; this is a defensive cap
 * against a pathologically long document, not a tuned budget — a district
 * whose contract is this long has bigger problems than this cap.
 */
const MAX_CONTRACT_TEXT_CHARS = 300_000;

/** Renders each chunk as "[3] Article IV.B · p. 12\n<text>", the same
 *  numbered-excerpt shape src/ee/policies/answer.ts uses for the Policy
 *  Library's Q&A feature — so CONTRACT_META_MARKER's cited_excerpts indexes
 *  have something unambiguous to refer back to. */
function formatContractExcerpts(excerpts: ContractChunkInput[]): string {
  return excerpts
    .map((x, i) => {
      const heading = [x.policyNumber, x.policyTitle].filter(Boolean).join(" ");
      const where = [heading || null, `p. ${x.pageNumber}`].filter(Boolean).join(" · ");
      return `[${i + 1}] ${where}\n${x.chunkText}`;
    })
    .join("\n\n");
}

/**
 * Separates a (non-streamed) contract review's prose from its trailing
 * citation metadata — same two-part contract src/ee/policies/answer.ts uses
 * for the streamed Policy Library Q&A, simplified: this call returns its full
 * response in one shot, so there's no partially-arrived marker to withhold
 * from a live UI, just a single split.
 */
const CONTRACT_META_MARKER = "<<<CONTRACT_META>>>";

function parseContractReviewResponse(raw: string): { text: string; citedExcerpts: number[] } {
  const idx = raw.indexOf(CONTRACT_META_MARKER);
  if (idx === -1) return { text: raw.trim(), citedExcerpts: [] };

  const text = raw.slice(0, idx).trim();
  const meta = parseJsonResponse<{ cited_excerpts?: unknown }>(raw.slice(idx + CONTRACT_META_MARKER.length));
  const citedExcerpts = Array.isArray(meta?.cited_excerpts)
    ? meta.cited_excerpts.map(Number).filter((n) => Number.isInteger(n) && n >= 1)
    : [];
  return { text, citedExcerpts };
}

/**
 * Appends the citation-metadata contract to the editable base prompt — kept
 * out of the stored/editable prompt (Admin → AI Prompts) for the same reason
 * src/ee/policies/answer.ts appends its own rules in code: a superuser tuning
 * the review's tone shouldn't be able to break the parser by editing away the
 * marker instructions.
 */
function buildContractReviewSystemPrompt(basePrompt: string): string {
  return [
    basePrompt.trim(),
    ``,
    `Any Teacher Contract excerpts above are numbered like "[3] Article IV.B · p. 12".`,
    `Respond in exactly two parts, in this order, with no code fences:`,
    `1. The review itself — plain prose, following the instructions above.`,
    `2. The exact marker ${CONTRACT_META_MARKER} on its own, then one line of JSON:`,
    `   {"cited_excerpts":[3,17]}`,
    `The marker must appear exactly once, only as that separator — never inside the review text.`,
    ``,
    `"cited_excerpts" lists the bracketed numbers of the excerpts your review actually quoted,`,
    `paraphrased, or otherwise drew on — not every excerpt you read. Leave it empty ([]) if`,
    `nothing in the contract text turned out to be relevant, or none was provided.`,
  ].join("\n");
}

async function buildContractReviewContext(
  title: string,
  description: string,
  recommendedAction: string,
  attachmentSummaries: { fileName: string; summary: string }[],
  excerpts: ContractChunkInput[]
): Promise<string> {
  let contextText = `Agenda Item: ${title}\n`;
  if (description) contextText += `Description: ${description}\n`;
  if (recommendedAction) contextText += `Recommended Action: ${recommendedAction}\n`;
  if (attachmentSummaries.length > 0) {
    contextText += `\nAttachment Summaries:\n`;
    for (const att of attachmentSummaries) {
      const safeName = await redactPii(att.fileName);
      contextText += `- ${safeName}: ${att.summary}\n`;
    }
  }
  if (excerpts.length > 0) {
    contextText += `\nTeacher Contract (numbered excerpts):\n${formatContractExcerpts(excerpts).slice(0, MAX_CONTRACT_TEXT_CHARS)}\n`;
  } else {
    contextText += `\n(No teacher contract has been marked in the district's Policy Library — there is nothing to compare this item against.)\n`;
  }
  return contextText;
}

async function generateItemContractReviewWithModel(
  modelName: string,
  title: string,
  contextText: string,
  systemPrompt: string,
  client: OpenAI
): Promise<ContractReviewModelResult | null> {
  try {
    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model: modelName,
      max_tokens: 1024,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: contextText },
      ],
      ...(await gatewayOptions("item-contract-review", modelName)),
    });
    logUsage(`Item contract review (${title}, ${modelName})`, startMs, response.usage);

    const choice = response.choices[0];
    const raw = messageText(choice?.message);
    if (!raw || raw === "SKIP") {
      if (!raw) {
        console.error(
          `[openai-compat] Item contract review empty for "${title}" on ${modelName}. ` +
            `finish_reason=${choice?.finish_reason ?? "?"} ` +
            `usage=${JSON.stringify(response.usage ?? {})}`
        );
      }
      return null;
    }
    const { text, citedExcerpts } = parseContractReviewResponse(raw);
    if (!text) return null;
    return { model: modelName, text, citedExcerpts };
  } catch (err) {
    console.error(`[openai-compat] Item contract review error for "${title}" on ${modelName}:`, err);
    return null;
  }
}

/**
 * Targeted "Contract" review of a single agenda item, run on the platform's
 * standard model (`aiModel`), like generateItemLegalReview.
 *
 * Unlike Legal review, which grounds on best-effort Policy Library retrieval,
 * `excerpts` is every already-indexed chunk of whichever document a superuser
 * gave the TEACHER_CONTRACT role (see policyDocuments.role), in
 * reading order — there is no search query to run against a single
 * authoritative document, so the caller either has the whole thing, chunked
 * and numbered, or has none of it (an empty array). The prompt is written to
 * say so honestly rather than invent a provision when empty. The model
 * reports back which numbered excerpts its review actually drew on (see
 * CONTRACT_META_MARKER), so the caller can cite specific contract language
 * instead of just "the whole document" — see contract-review.ts.
 *
 * `tenantId` is required for the same reason as generateItemLegalReview:
 * getPrompt() needs it explicitly inside a durable workflow step.
 */
export async function generateItemContractReview(
  title: string,
  description: string,
  recommendedAction: string,
  attachmentSummaries: { fileName: string; summary: string }[],
  excerpts: ContractChunkInput[],
  tenantId: string
): Promise<ContractReviewModelResult | null> {
  const [client, { model }, basePrompt] = await Promise.all([
    getClient(tenantId),
    getModels(),
    getPrompt("item_contract_review", tenantId),
  ]);
  const contextText = await buildContractReviewContext(
    title,
    description,
    recommendedAction,
    attachmentSummaries,
    excerpts
  );
  const systemPrompt = buildContractReviewSystemPrompt(basePrompt);

  return generateItemContractReviewWithModel(model, title, contextText, systemPrompt, client);
}

/** The Learning review's single model result, or null if the call failed or
 *  returned nothing usable. */
export interface LearningReviewResult {
  model: string;
  text: string;
}

/** Attachment text handed to the Learning review, per file. */
export interface LearningReviewAttachment {
  fileName: string;
  /** Extracted, PII-redacted document text — not the stored aiSummary. */
  text: string;
}

/**
 * Bounds the district learning-goals document handed to the model. A strategic
 * plan or SIP is short by document standards; this only exists so a district
 * that gives the role to a 400-page binder degrades instead of blowing the
 * context window.
 */
const MAX_LEARNING_PLAN_CHARS = 120_000;

async function buildLearningReviewContext(
  title: string,
  description: string,
  recommendedAction: string,
  attachments: LearningReviewAttachment[],
  learningPlanText: string | null
): Promise<string> {
  let contextText = `Agenda Item: ${title}\n`;
  if (description) contextText += `Description: ${description}\n`;
  if (recommendedAction) contextText += `Recommended Action: ${recommendedAction}\n`;
  if (attachments.length > 0) {
    // Full extracted text rather than the stored aiSummary: this review's
    // whole job is checking claims made in the packet, and a summary is
    // exactly the step that drops "which study, which grades, which tier".
    contextText += `\nAttachment Text:\n`;
    for (const att of attachments) {
      const safeName = await redactPii(att.fileName);
      contextText += `\n--- ${safeName} ---\n${att.text}\n`;
    }
  } else {
    contextText += `\n(No readable attachment text was available for this item.)\n`;
  }
  if (learningPlanText) {
    contextText += `\nDistrict Learning Goals:\n${learningPlanText.slice(0, MAX_LEARNING_PLAN_CHARS)}\n`;
  } else {
    contextText += `\n(No district learning goals document is on file — the district has not given that role to a Library document.)\n`;
  }
  return contextText;
}

/**
 * Targeted "Learning" review of a single agenda item — what a curriculum- and
 * instruction-focused reviewer would want asked before the board votes.
 *
 * Runs on the platform's standard `aiModel`, like every targeted review.
 *
 * `learningPlanText` is the full text of whichever Library document holds the
 * LEARNING_PLAN role, or null when none does. Null is a normal case, not an
 * error — most of what this review looks for is checkable from the item
 * alone, and the prompt is written to say plainly that no plan is on file
 * rather than inventing district priorities.
 *
 * `tenantId` is required for the same reason as the other two: getPrompt()
 * needs it explicitly inside a durable workflow step.
 */
export async function generateItemLearningReview(
  title: string,
  description: string,
  recommendedAction: string,
  attachments: LearningReviewAttachment[],
  learningPlanText: string | null,
  tenantId: string
): Promise<LearningReviewResult | null> {
  const [client, { model }, systemPrompt] = await Promise.all([
    getClient(tenantId),
    getModels(),
    getPrompt("item_learning_review", tenantId),
  ]);
  const contextText = await buildLearningReviewContext(
    title,
    description,
    recommendedAction,
    attachments,
    learningPlanText
  );

  try {
    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model,
      max_tokens: 1024,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: contextText },
      ],
      ...(await gatewayOptions("item-learning-review", model)),
    });
    logUsage(`Item learning review (${title}, ${model})`, startMs, response.usage);

    const choice = response.choices[0];
    const text = messageText(choice?.message);
    if (!text || text === "SKIP") {
      if (!text) {
        console.error(
          `[openai-compat] Item learning review empty for "${title}" on ${model}. ` +
            `finish_reason=${choice?.finish_reason ?? "?"} ` +
            `usage=${JSON.stringify(response.usage ?? {})}`
        );
      }
      return null;
    }
    return { model, text };
  } catch (err) {
    console.error(`[openai-compat] Item learning review error for "${title}":`, err);
    return null;
  }
}

/** The Board Questions review's single model result, or null if the call
 *  failed or returned nothing usable. */
export interface BoardQuestionsReviewResult {
  model: string;
  text: string;
}

/** Attachment text handed to the Board Questions review, per file. */
export interface BoardQuestionsAttachment {
  fileName: string;
  /** Extracted, PII-redacted document text — not the stored aiSummary. */
  text: string;
}

async function buildBoardQuestionsContext(
  title: string,
  description: string,
  recommendedAction: string,
  attachments: BoardQuestionsAttachment[]
): Promise<string> {
  let contextText = `Agenda Item: ${title}\n`;
  if (description) contextText += `Description: ${description}\n`;
  if (recommendedAction) contextText += `Recommended Action: ${recommendedAction}\n`;
  if (attachments.length > 0) {
    // Full extracted text rather than the stored aiSummary, same as the
    // Learning review: this lens answers "does the packet say X", and a
    // summary is exactly the step that drops the dollar figure, the fund line
    // and the implementation date the question is about.
    contextText += `\nAttachment Text:\n`;
    for (const att of attachments) {
      const safeName = await redactPii(att.fileName);
      contextText += `\n--- ${safeName} ---\n${att.text}\n`;
    }
  } else {
    contextText += `\n(No readable attachment text was available for this item — the packet for this item is the description and recommended action above, and nothing else.)\n`;
  }
  return contextText;
}

/**
 * Targeted "Questions" review of a single agenda item — the questions a board
 * member is most likely to ask about it, each marked as answered or unanswered
 * by the packet as written.
 *
 * The meta lens: unlike Legal, Contract and Learning it is not scoped to a
 * domain, so it takes no grounding document. What it compares the item against
 * is the item itself — the questions it raises against the ones it answers —
 * which is why there is nothing here to retrieve or to mark in the Library.
 *
 * Runs on the platform's standard `aiModel`, like every targeted review.
 *
 * `max_tokens` is larger than the other reviews'. Those return a handful of
 * flags; this one returns six to eight questions, each with its own
 * answered/not-answered verdict, and truncation would silently drop the tail
 * of a list that is deliberately ordered most-likely-first.
 *
 * `tenantId` is required for the same reason as the other three: getPrompt()
 * needs it explicitly inside a durable workflow step.
 */
export async function generateItemBoardQuestions(
  title: string,
  description: string,
  recommendedAction: string,
  attachments: BoardQuestionsAttachment[],
  tenantId: string
): Promise<BoardQuestionsReviewResult | null> {
  const [client, { model }, systemPrompt] = await Promise.all([
    getClient(tenantId),
    getModels(),
    getPrompt("item_board_questions", tenantId),
  ]);
  const contextText = await buildBoardQuestionsContext(
    title,
    description,
    recommendedAction,
    attachments
  );

  try {
    const startMs = Date.now();
    const response = await client.chat.completions.create({
      model,
      max_tokens: 1536,
      temperature: 0.3,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: contextText },
      ],
      ...(await gatewayOptions("item-board-questions", model)),
    });
    logUsage(`Item board questions review (${title}, ${model})`, startMs, response.usage);

    const choice = response.choices[0];
    const text = messageText(choice?.message);
    if (!text || text === "SKIP") {
      if (!text) {
        console.error(
          `[openai-compat] Item board questions review empty for "${title}" on ${model}. ` +
            `finish_reason=${choice?.finish_reason ?? "?"} ` +
            `usage=${JSON.stringify(response.usage ?? {})}`
        );
      }
      return null;
    }
    return { model, text };
  } catch (err) {
    console.error(`[openai-compat] Item board questions review error for "${title}":`, err);
    return null;
  }
}
