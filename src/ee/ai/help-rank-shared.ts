/**
 * Request and response shapes for ranking help topics with a decision model
 * (TypeSafe AI's Jev, through the AI Gateway's TypeSafe endpoint).
 *
 * The help assistant has two jobs that used to be one: decide which guides the
 * answering model gets to read, then write the answer. The first was keyword
 * ranking (src/lib/help/search.ts), which misses a question phrased in words
 * the corpus never uses. This module frames that first job as one typed
 * `choice` question — "which of these guides answers this?" — so a model that
 * returns a probability per guide can order the corpus instead.
 *
 * It only reorders. The answering model still reads the guides and writes the
 * reply, the keyword ranking still runs, and any failure here leaves the route
 * on exactly the order it had before. Pure data in, pure data out — the call
 * itself lives in openai-compat.ts beside the other gateway calls.
 *
 * Disclosure is the same as the answering call's: the caller's own
 * role-filtered slice of the static help corpus plus the question they typed.
 * No meeting content reaches it.
 */

import type { HelpTopic } from "@/lib/help/types";

/** The choice label meaning "none of these guides answers it". Topic ids are
 *  kebab-case slugs, so this cannot collide with one. */
export const NO_TOPIC_LABEL = "__none__";

/** Body excerpt per topic. The title and phrasings carry most of the signal;
 *  the excerpt is there for questions phrased around a detail in the body. */
const BODY_EXCERPT_CHARS = 400;

export interface HelpRankContext {
  question: string;
  /** Route the user is on — "how do I publish this" means something here. */
  currentPath?: string | null;
  /** Candidates, already filtered to what this caller may be told about. */
  topics: HelpTopic[];
}

/** Help-topic markup (see HelpTopicBody) reduced to plain text. */
function plainBody(body: string): string {
  return body
    .replace(/:icon:[a-z0-9-]+:/g, "")
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function describeTopic(t: HelpTopic): string {
  const parts = [t.title];
  if (t.phrasings?.length) parts.push(`Asked as: ${t.phrasings.join(" / ")}`);
  const body = plainBody(t.body);
  parts.push(body.length > BODY_EXCERPT_CHARS ? `${body.slice(0, BODY_EXCERPT_CHARS)}…` : body);
  return parts.join("\n");
}

/** Body for `POST /typesafe/v1/systemone`, minus `model` and the gateway options. */
export function buildHelpRankRequest(ctx: HelpRankContext): {
  state: { question: string; page?: string };
  questions: { article: { type: "choice"; instructions: string; criteria: Record<string, string> } };
} {
  const criteria: Record<string, string> = {};
  for (const t of ctx.topics) criteria[t.id] = describeTopic(t);
  criteria[NO_TOPIC_LABEL] = "None of these guides answers the question.";

  return {
    state: {
      question: ctx.question,
      ...(ctx.currentPath ? { page: ctx.currentPath } : {}),
    },
    questions: {
      article: {
        type: "choice",
        instructions:
          "A user of a school board agenda app typed this question into the help panel. " +
          "Which help guide answers it?",
        criteria,
      },
    },
  };
}

/** The model's answer: every offered topic with its probability, highest
 *  first, plus the probability it gave "none of these". */
export interface HelpRanking {
  scored: { id: string; p: number }[];
  none: number;
}

/**
 * The model's ranking, highest probability first.
 *
 * Returns null — "no ranking, keep the keyword order" — for anything that is
 * not a well-formed choice answer. Labels the caller did not offer are
 * dropped, so a malformed response cannot introduce a topic this user was
 * not allowed to see.
 */
export function parseHelpRankResponse(raw: unknown, validIds: Set<string>): HelpRanking | null {
  const probabilities = (raw as { answers?: { article?: { probabilities?: unknown } } } | null)
    ?.answers?.article?.probabilities;
  if (!probabilities || typeof probabilities !== "object" || Array.isArray(probabilities)) {
    return null;
  }

  const entries = Object.entries(probabilities as Record<string, unknown>);
  const scored = entries
    .filter(
      (e): e is [string, number] =>
        validIds.has(e[0]) && typeof e[1] === "number" && Number.isFinite(e[1])
    )
    .sort((a, b) => b[1] - a[1])
    .map(([id, p]) => ({ id, p }));
  if (scored.length === 0) return null;

  const none = (probabilities as Record<string, unknown>)[NO_TOPIC_LABEL];
  return { scored, none: typeof none === "number" && Number.isFinite(none) ? none : 0 };
}

/**
 * The final candidate order: the model's ranking first, then anything the
 * keyword ranker found that the model did not rank, then the rest of the
 * visible corpus. Every visible topic appears once; nothing else appears.
 */
export function mergeHelpRanking<T extends { id: string }>(
  modelOrder: string[] | null,
  keywordRanked: T[],
  visible: T[]
): T[] {
  const byId = new Map(visible.map((t) => [t.id, t]));
  const seen = new Set<string>();
  const out: T[] = [];
  const push = (t: T | undefined) => {
    if (!t || seen.has(t.id)) return;
    seen.add(t.id);
    out.push(t);
  };
  for (const id of modelOrder ?? []) push(byId.get(id));
  for (const t of keywordRanked) push(byId.get(t.id));
  for (const t of visible) push(t);
  return out;
}

/**
 * How much of the model's probability the trimmed shortlist must cover. The
 * shortlist is what the answering model reads, so this is the dial between
 * "reads less" and "misses the guide that answers it".
 */
export const HELP_RANK_MASS = 0.95;
/** Never send fewer than this, however confident the model is. */
export const HELP_RANK_MIN_TOPICS = 6;
/** Keyword hits always ride along, so a confidently wrong ranking still
 *  leaves the answering model the guides that share the question's words. */
export const HELP_RANK_KEYWORD_SAFETY = 3;

/**
 * The guides the answering model gets to read.
 *
 * Without a ranking — decision model unset or failed — this is exactly the
 * route's original behaviour: keyword order, padded, capped at `max`.
 *
 * With one, the list is cut to the smallest prefix of the model's order that
 * covers HELP_RANK_MASS of its probability over real topics (at least
 * HELP_RANK_MIN_TOPICS), plus the top keyword hits. That is the point of the
 * ranking: the answering model reads a handful of guides instead of `max`.
 *
 * Not trimmed when the model's likeliest answer is "none of these": it is
 * saying it does not know, and then the answering model should see as much
 * as it can rather than a shortlist of guesses.
 */
export function selectHelpTopics<T extends { id: string }>(
  ranking: HelpRanking | null,
  keywordRanked: T[],
  visible: T[],
  max: number
): { topics: T[]; trimmed: boolean } {
  const ordered = mergeHelpRanking(ranking?.scored.map((s) => s.id) ?? null, keywordRanked, visible);
  if (!ranking || ranking.none >= ranking.scored[0]!.p) {
    return { topics: ordered.slice(0, max), trimmed: false };
  }

  const total = ranking.scored.reduce((sum, s) => sum + s.p, 0);
  if (!(total > 0)) return { topics: ordered.slice(0, max), trimmed: false };

  const keep = new Set<string>();
  let covered = 0;
  for (const s of ranking.scored) {
    if (keep.size >= HELP_RANK_MIN_TOPICS && covered >= HELP_RANK_MASS) break;
    keep.add(s.id);
    covered += s.p / total;
  }
  for (const t of keywordRanked.slice(0, HELP_RANK_KEYWORD_SAFETY)) keep.add(t.id);

  const topics = ordered.filter((t) => keep.has(t.id)).slice(0, max);
  return { topics, trimmed: topics.length < Math.min(max, ordered.length) };
}
