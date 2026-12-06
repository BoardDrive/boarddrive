/**
 * Client-safe types for the AI Minutes Review — the minutes editor's answer to
 * the agenda editor's Quality Review.
 *
 * Mirrors `src/ee/ai/minutes-review-shared.ts` so neither the drawer nor the
 * hook that drives it pulls in an EE server module, exactly as
 * `ai-review-types.ts` mirrors `feedback-shared.ts`.
 *
 * The two reviews answer different questions and deliberately do not share a
 * category set. The agenda review asks "is this agenda ready to publish" —
 * clarity, missing motions, compliance. This one runs two passes over the
 * draft and each answers one question:
 *
 *   facts    where does the draft disagree with the AI record of what
 *            actually happened?
 *   writing  is anything misspelled or ungrammatical?
 *
 * They are separate categories, and separate buckets in the drawer, because
 * they are separate kinds of problem. A wrong vote tally is a falsified board
 * record; "recieve" is a typo. Ranking them on one Critical/Warning/Check
 * scale makes the factual list less credible, and a secretary who learns the
 * list is mostly typos stops reading it.
 *
 * There is still no `clarity` and no `style` here. The writing pass reports
 * errors, not preferences — how the minutes read is the secretary's call.
 */
export type MinutesFindingSeverity = "critical" | "warning" | "suggestion";

export type MinutesFindingCategory =
  /** A stated fact in the draft contradicts the AI record. */
  | "fact"
  /** Vote tally, individual votes, or the carried/failed outcome disagree. */
  | "vote"
  /** Motion wording is materially different from what the AI record has. */
  | "motion"
  /** Wrong person named as mover, seconder, speaker, or actor. */
  | "attribution"
  /** A recorded time disagrees with the AI record's ordering or clock. */
  | "time"
  /** The AI record has a motion, vote, or action the draft never records. */
  | "omission"
  /** The draft asserts something the AI record does not support at all. */
  | "unsupported"
  /* ── The writing pass's two. See MINUTES_WRITING_CATEGORIES below. ── */
  /** Misspelling, typo, or a proper noun capitalised inconsistently. */
  | "spelling"
  /** Grammar, punctuation, or a missing word. */
  | "grammar";

/**
 * The writing pass's categories.
 *
 * Kept as a set rather than left implicit because two rules hang off it: a
 * writing finding always carries `suggestion` severity (a writing error that
 * changes a fact belongs to the facts pass, under the factual category it
 * affects), and the drawer buckets these together instead of by severity.
 */
export const MINUTES_WRITING_CATEGORIES: ReadonlySet<MinutesFindingCategory> =
  new Set<MinutesFindingCategory>(["spelling", "grammar"]);

/** Is this finding the writing pass's rather than the facts pass's? */
export function isMinutesWritingFinding(
  f: Pick<MinutesFinding, "category">
): boolean {
  return MINUTES_WRITING_CATEGORIES.has(f.category);
}

export interface MinutesFinding {
  id: string;
  severity: MinutesFindingSeverity;
  category: MinutesFindingCategory;
  /** Which entry on the sheet this is about, so a click can scroll to it. */
  scope: { sectionId?: string; itemId?: string };
  title: string;
  /** What the draft says, what the AI record says, and why they disagree. */
  detail: string;
  /** Quoted from the draft, so the secretary can find the words to change. */
  draftQuote?: string;
  /** Quoted from the AI record — the reading the facts pass treats as
      correct. Never set on a writing finding: that pass is never shown the
      AI record. */
  aiQuote?: string;
  suggestedFix?: string;
}

export interface MinutesReview {
  summary: string;
  findings: MinutesFinding[];
  /** Only spelling and grammar were checked: the meeting had no AI Minutes to
      compare the draft against. Absent on a full review. */
  writingOnly?: boolean;
}

/** A finding the secretary has looked at and accepted. Stored outside the
    generated content so it survives a re-run, same as the agenda review's. */
export interface MinutesReviewAck {
  key: string;
  title: string;
  severity: MinutesFindingSeverity;
  acknowledgedAt: string;
}

/**
 * Stable identity for a finding across re-runs. Finding ids are per-run, but
 * (scope, category) re-identifies the same disagreement when the model
 * re-reports it — the same rule `ackKeyForFinding` uses on the agenda side.
 */
export function minutesAckKey(
  f: Pick<MinutesFinding, "category" | "scope">
): string {
  return `${f.scope.itemId ?? f.scope.sectionId ?? "meeting"}:${f.category}`;
}

export interface MinutesReviewResponse {
  meetingId: string;
  content: MinutesReview;
  acks: MinutesReviewAck[];
  model: string | null;
  generatedAt: string;
}
