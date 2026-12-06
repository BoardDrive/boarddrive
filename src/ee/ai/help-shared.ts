/**
 * Shared types and helpers for the in-app help assistant ("Ask BoardDrive").
 *
 * The corpus lives in src/lib/help — plain data, no AI — and is filtered to
 * the caller's role before it ever reaches here. This module turns that slice
 * into a prompt and parses what comes back.
 *
 * Deliberately narrow: the assistant answers "how do I use this app", never
 * "what is in this agenda". No meeting content, attachment text, or minutes
 * reach the provider, which keeps student data out of the AI call entirely.
 */

import type { HelpTopic } from "@/lib/help/types";

export interface HelpAnswer {
  /** Markdown, same subset the corpus uses: paragraphs and **bold**. */
  answer: string;
  /** Topic ids the answer drew on. Validated against the corpus by the caller. */
  citedTopicIds: string[];
  /** Whether the model believes the corpus actually covered the question. */
  answered: boolean;
}

/**
 * Separates the streamed prose answer from the trailing citation metadata —
 * see buildHelpMessages. Chosen to be extremely unlikely to occur in ordinary
 * prose, and the prompt tells the model it is reserved for this one purpose.
 */
export const CITATIONS_MARKER = "<<<CITATIONS>>>";

export interface HelpQuestionContext {
  question: string;
  /** Prior turns, oldest first. Trimmed by the caller. */
  history?: { role: "user" | "assistant"; content: string }[];
  topics: HelpTopic[];
  role: string;
  /** Route the user is on, so "here" means something. */
  currentPath?: string | null;
}

/**
 * Serialises the filtered corpus. Ids are what the model cites back.
 *
 * `phrasings` come along because the ranker upstream only decides which topics
 * are in the prompt — the model still has to pick between them. Seeing the
 * questions a topic is meant to answer is what stops it citing the guide that
 * merely shares vocabulary with the question.
 */
function renderCorpus(topics: HelpTopic[]): string {
  return topics
    .map((t) => {
      const asked = t.phrasings?.length ? `\nAsked as: ${t.phrasings.join(" / ")}` : "";
      return `### ${t.id}\nTitle: ${t.title}${asked}\n${t.body}`;
    })
    .join("\n\n");
}

/**
 * `basePrompt` is the district-editable persona from the prompt registry
 * (key: help_assistant). The rules and corpus below are appended rather than
 * left editable — a district tuning tone should not be able to remove the
 * grounding constraints or the privacy boundary.
 */
export function buildHelpMessages(
  ctx: HelpQuestionContext,
  basePrompt: string
): {
  system: string;
  messages: { role: "user" | "assistant"; content: string }[];
} {
  const system = [
    basePrompt.trim(),
    ``,
    `The person asking has the role: ${ctx.role}.`,
    ctx.currentPath ? `They are currently on the page: ${ctx.currentPath}` : ``,
    ``,
    `Answer ONLY from the reference guides below. They have already been`,
    `filtered to what this person is allowed to see and do, so:`,
    `- Never describe a control the guides do not mention. If the guides do not`,
    `  cover it, say so and set "answered" to false.`,
    `- Never tell them to do something the guides say their role cannot do.`,
    `  Say who can do it instead — usually their district's superuser.`,
    `- Never invent settings, buttons, menu names, or keyboard shortcuts.`,
    ``,
    `You cannot see their meetings, agenda items, attachments, or minutes, and`,
    `you must not pretend otherwise. If asked about the content of a specific`,
    `meeting ("what is on the June agenda?"), say you can explain how to find`,
    `it but cannot read it, and point them at the right page.`,
    ``,
    `Style: answer in 2-4 short sentences of plain language, as a colleague`,
    `would. Use **bold** for control names. No headings, no bullet lists, no`,
    `preamble like "Great question". Do not mention "the guides" or "the`,
    `documentation" — just answer.`,
    ``,
    `Respond in exactly two parts, in this order, with no code fences:`,
    `1. The answer itself — plain markdown text, nothing before or after it.`,
    `2. The exact marker ${CITATIONS_MARKER} on its own, then one line of JSON:`,
    `   {"citedTopicIds": ["topic-id"], "answered": true}`,
    `The marker must appear exactly once, only as that separator — never inside`,
    `the answer text itself.`,
    ``,
    `REFERENCE GUIDES`,
    renderCorpus(ctx.topics),
  ]
    .filter(Boolean)
    .join("\n");

  const messages: { role: "user" | "assistant"; content: string }[] = [
    ...(ctx.history ?? []),
    { role: "user", content: ctx.question },
  ];

  return { system, messages };
}

/** Strips ``` fences some providers add despite instructions. */
export function stripFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "")
    .trim();
}

/**
 * Parses model output. Returns null on any structural problem so the caller
 * can fall back to keyword search rather than render half an answer.
 */
export function parseHelpAnswer(raw: string, validIds: Set<string>): HelpAnswer | null {
  if (!raw || raw.trim().length < 2) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;

  const obj = parsed as Record<string, unknown>;
  const answer = typeof obj.answer === "string" ? obj.answer.trim() : "";
  if (!answer) return null;

  // Drop ids the model invented or that aren't in this user's slice — a
  // citation the reader cannot open is worse than no citation.
  const citedTopicIds = Array.isArray(obj.citedTopicIds)
    ? obj.citedTopicIds.filter((id): id is string => typeof id === "string" && validIds.has(id))
    : [];

  return {
    answer,
    citedTopicIds,
    answered: obj.answered !== false,
  };
}

/**
 * Longest suffix of `text` that is also a (possibly full) prefix of `marker`.
 * Used to withhold the tail of a growing stream that might still turn into
 * the marker on the next chunk — showing it early would flash raw marker
 * characters into the answer bubble.
 */
function partialMarkerSuffixLength(text: string, marker: string): number {
  const max = Math.min(text.length, marker.length - 1);
  for (let len = max; len > 0; len--) {
    if (text.endsWith(marker.slice(0, len))) return len;
  }
  return 0;
}

/**
 * Splits accumulated stream text into the part of the answer that is safe to
 * show right now, and (once the marker has fully arrived) the raw metadata
 * tail. Called on every chunk with the full text so far — see
 * streamChatCompletion's `onText`, which is cumulative, not incremental.
 */
export function splitHelpStream(fullText: string): {
  safeAnswer: string;
  foundMarker: boolean;
  metaRaw: string;
} {
  const idx = fullText.indexOf(CITATIONS_MARKER);
  if (idx !== -1) {
    return {
      safeAnswer: fullText.slice(0, idx).trim(),
      foundMarker: true,
      metaRaw: fullText.slice(idx + CITATIONS_MARKER.length),
    };
  }
  const withhold = partialMarkerSuffixLength(fullText, CITATIONS_MARKER);
  return {
    safeAnswer: fullText.slice(0, fullText.length - withhold),
    foundMarker: false,
    metaRaw: "",
  };
}

/**
 * Parses the finished two-part stream (answer + marker + citation JSON) into
 * a HelpAnswer. Falls back to the legacy single-JSON-blob shape when the
 * marker never showed up — a model that ignored the two-part instruction
 * still answers, it just costs the streaming benefit for that one turn.
 */
export function parseHelpStreamAnswer(raw: string, validIds: Set<string>): HelpAnswer | null {
  const cleaned = stripFences(raw);
  const { safeAnswer, foundMarker, metaRaw } = splitHelpStream(cleaned);
  if (!foundMarker) return parseHelpAnswer(cleaned, validIds);

  const answer = safeAnswer.trim();
  if (!answer) return null;

  let meta: unknown;
  try {
    meta = JSON.parse(stripFences(metaRaw));
  } catch {
    meta = null;
  }
  const obj =
    meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : {};
  const citedTopicIds = Array.isArray(obj.citedTopicIds)
    ? obj.citedTopicIds.filter((id): id is string => typeof id === "string" && validIds.has(id))
    : [];

  return {
    answer,
    citedTopicIds,
    answered: obj.answered !== false,
  };
}

/** Max prior turns kept. Help conversations are short; this bounds cost. */
export const MAX_HISTORY_TURNS = 6;
