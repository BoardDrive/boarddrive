/**
 * Picks which earlier meetings count as "similar" to the one under review.
 *
 * `meetings.type` is not trusted: districts label it inconsistently, and a
 * committee meeting is poor precedent for a regular board meeting. Similarity
 * is read from what the meeting is called and how its agenda is laid out.
 */

export interface SimilarityCandidate {
  id: string;
  title: string;
  date: string;
  sectionTitles: string[];
}

/** Below this a meeting is a different kind of meeting, and is left out rather than padded in. */
export const MIN_MEETING_SIMILARITY = 0.45;

const MONTHS = new Set([
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",
  "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
]);
// Words on nearly every title in the district's own kind of meeting, so they
// say nothing about which kind this one is. "committee" and "whole" are NOT
// here: they are exactly what separates a committee meeting from a board one.
const NOISE = new Set([
  "meeting", "the", "of", "and", "a", "for", "special", "annual",
  "school", "board", "education", "regular",
]);
// Sections every agenda carries as scaffolding rather than as agenda content.
const SCAFFOLD = new Set(["meeting agenda", "other attachments"]);

function stem(word: string): string {
  return word.length > 3 && word.endsWith("s") ? word.slice(0, -1) : word;
}

function tokens(text: string, dropNoise: boolean): Set<string> {
  const out = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (raw.length < 2 || /^\d+(st|nd|rd|th)?$/.test(raw) || raw === "am" || raw === "pm") continue;
    if (MONTHS.has(raw)) continue;
    const word = stem(raw);
    if (dropNoise && NOISE.has(word)) continue;
    out.add(word);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return shared / (a.size + b.size - shared);
}

/** A section's identity without its number, time, or "(Closed)" style asides. */
function sectionTokens(title: string): Set<string> | null {
  const bare = title.replace(/\([^)]*\)/g, " ").replace(/\s+-\s+.*$/, " ");
  const t = tokens(bare, false);
  if (t.size === 0 || SCAFFOLD.has([...t].join(" "))) return null;
  return t;
}

/** Best-match overlap in both directions, so a renamed or reworded section still mostly counts. */
function layoutSimilarity(a: string[], b: string[]): number {
  const left = a.map(sectionTokens).filter((t): t is Set<string> => t !== null);
  const right = b.map(sectionTokens).filter((t): t is Set<string> => t !== null);
  if (left.length === 0 || right.length === 0) return 0;
  const oneWay = (from: Set<string>[], to: Set<string>[]) =>
    from.reduce((sum, f) => sum + Math.max(...to.map((t) => jaccard(f, t))), 0) / from.length;
  return (oneWay(left, right) + oneWay(right, left)) / 2;
}

/** 0..1. Title and section layout weigh equally; a title with nothing left after cleaning defers to layout. */
export function meetingSimilarity(
  current: { title: string; sectionTitles: string[] },
  other: { title: string; sectionTitles: string[] }
): number {
  const a = tokens(current.title, true);
  const b = tokens(other.title, true);
  const layout = layoutSimilarity(current.sectionTitles, other.sectionTitles);
  // Both titles reduce to nothing ("Regular Meeting", "School Board Meeting"):
  // the name carries no signal, so the agenda layout decides alone.
  if (a.size === 0 && b.size === 0) return layout;
  return 0.5 * jaccard(a, b) + 0.5 * layout;
}

/** The `limit` most recent candidates that clear the bar, newest first. */
export function pickSimilarMeetings(
  current: { title: string; sectionTitles: string[] },
  candidates: SimilarityCandidate[],
  limit: number
): SimilarityCandidate[] {
  return candidates
    .filter((c) => meetingSimilarity(current, c) >= MIN_MEETING_SIMILARITY)
    .sort((x, y) => y.date.localeCompare(x.date))
    .slice(0, limit);
}
