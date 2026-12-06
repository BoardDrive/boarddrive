/**
 * Request and response shapes for asking a decision model (TypeSafe AI's Jev,
 * through the AI Gateway's TypeSafe endpoint) which earlier meetings are the
 * same kind of meeting as the one under Quality Review.
 *
 * Each candidate gets its own yes/no question, answered in parallel inside one
 * request, so every meeting carries an independent probability (the same shape
 * as page-rank-shared.ts: `type: "noul"`, read from `answers.<id>.noul`).
 * Similarity is judged from titles and section titles only — `meetings.type`
 * is not trusted, because districts label it inconsistently.
 *
 * This is the first-line picker; similar-meetings.ts is the fallback when the
 * call is off, fails, or times out. Pure data in, pure data out — the call
 * lives in openai-compat.ts.
 *
 * Disclosure: meeting titles and section titles (closed-session ones included,
 * on the same terms as the review itself) and nothing else — no item text.
 */

/** Probability at or above which Jev's "same kind of meeting" counts as a yes. */
export const MEETING_MATCH_THRESHOLD = 0.5;

export interface MeetingMatchSubject {
  title: string;
  sectionTitles: string[];
}

export interface MeetingMatchCandidate extends MeetingMatchSubject {
  id: string;
  date: string;
}

const candidateKey = (index: number) => `m${index}`;

function describe(m: MeetingMatchSubject): string {
  return `Title: ${m.title}\nSections: ${m.sectionTitles.join(" | ") || "(none)"}`;
}

/** Body for `POST /typesafe/v1/systemone`, minus `model` and the gateway options. */
export function buildMeetingMatchRequest(
  current: MeetingMatchSubject,
  candidates: MeetingMatchCandidate[]
): {
  state: { current_meeting: string };
  questions: Record<string, { type: "noul"; instructions: string }>;
} {
  const questions: Record<string, { type: "noul"; instructions: string }> = {};
  candidates.forEach((c, i) => {
    questions[candidateKey(i)] = {
      type: "noul",
      instructions:
        `A school board secretary is reviewing the current meeting (see state). ` +
        `Is the meeting below the same kind of meeting, so that its agenda is fair precedent for the current one? ` +
        `A regular board meeting is not the same kind as a committee meeting, a Committee of the Whole, ` +
        `a special meeting, or a notice of quorum. Judge by what the meeting is and how its agenda is laid out, ` +
        `not by the date.\n\n${describe(c)}`,
    };
  });
  return { state: { current_meeting: describe(current) }, questions };
}

/**
 * Candidate id → probability that it is the same kind of meeting. Null when
 * the response carries no usable answer, which sends the caller to the
 * fallback. Keys that were not asked about are ignored.
 */
export function parseMeetingMatchResponse(
  raw: unknown,
  candidates: MeetingMatchCandidate[]
): Map<string, number> | null {
  const answers = (raw as { answers?: Record<string, unknown> } | null)?.answers;
  if (!answers || typeof answers !== "object") return null;
  const scores = new Map<string, number>();
  candidates.forEach((c, i) => {
    const answer = answers[candidateKey(i)] as { noul?: unknown; probability?: unknown } | undefined;
    const p = typeof answer?.noul === "number" ? answer.noul : answer?.probability;
    if (typeof p === "number" && Number.isFinite(p)) scores.set(c.id, p);
  });
  return scores.size > 0 ? scores : null;
}

/** The `limit` newest candidates Jev said yes to. */
export function pickByMatchScores(
  candidates: MeetingMatchCandidate[],
  scores: Map<string, number>,
  limit: number
): MeetingMatchCandidate[] {
  return candidates
    .filter((c) => (scores.get(c.id) ?? 0) >= MEETING_MATCH_THRESHOLD)
    .sort((x, y) => y.date.localeCompare(x.date))
    .slice(0, limit);
}
