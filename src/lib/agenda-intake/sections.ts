/**
 * Where an emailed item lands on the agenda.
 *
 * "Add student achievement data to Discussion" names a section in the sender's
 * words, not the district's. The model's job is to report which words those
 * were; choosing a real section from them is this module's, and it is done with
 * string comparison rather than a second model call for one reason: the set of
 * valid answers is small, known, and already in hand. A model asked to pick
 * from a list can return something not on it. This cannot.
 *
 * Matching is ordered from certain to merely likely, and stops as soon as one
 * tier produces exactly one candidate. A tier that produces two candidates is
 * an ambiguous answer, not a coin flip: it yields nothing and the caller falls
 * back to the district's configured landing section, which is the outcome a
 * superintendent can see and fix.
 */

/** Anything with a title to compare — sections, and meetings (see ./meetings.ts). */
export interface MatchableSection {
  title: string;
}

export type SectionMatchTier = "exact" | "prefix" | "contains" | "overlap";

export interface SectionMatch<T extends MatchableSection> {
  section: T;
  tier: SectionMatchTier;
}

/**
 * Section titles are routinely numbered and punctuated ("7. Discussion Items",
 * "IV — New Business"), and none of that is what the sender said. Strip it to
 * comparable words.
 */
function normalize(title: string): string {
  return title
    .toLowerCase()
    .replace(/[‘’“”]/g, "'")
    .replace(/^[\s\d.)(ivxlc]*[.)\-–—:]\s*/i, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words too common in agenda section titles to carry a match on their own. */
const STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "of", "for", "to", "in", "on",
  "items", "item", "section", "board", "new", "old",
]);

function contentWords(value: string): string[] {
  return normalize(value)
    .split(" ")
    .filter((w) => w.length > 2 && !STOPWORDS.has(w));
}

/** The single element of `matches`, or null when there are none or many. */
function sole<T>(matches: T[]): T | null {
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Resolve the model's section hint against the meeting's real sections.
 *
 * `candidates` should already be narrowed to sections the sender is allowed to
 * create in — this function does not consult permissions, and must not become
 * the place that decides them.
 */
export function matchSection<T extends MatchableSection>(
  hint: string | null | undefined,
  candidates: T[]
): SectionMatch<T> | null {
  if (!hint || candidates.length === 0) return null;
  const wanted = normalize(hint);
  if (!wanted) return null;

  // A hint made only of stopwords ("items", "the section") carries no
  // information, and the substring tiers below will still find a home for it:
  // "items" is a substring of "Old Business Items" and would land there, for
  // no reason the sender would recognise. Bail before matching, so a
  // contentless hint reaches the fallback section instead of a plausible-
  // looking wrong one.
  const wantedWords = new Set(contentWords(hint));
  if (wantedWords.size === 0) return null;

  const exact = sole(candidates.filter((s) => normalize(s.title) === wanted));
  if (exact) return { section: exact, tier: "exact" };

  const prefix = sole(
    candidates.filter((s) => {
      const title = normalize(s.title);
      return title.startsWith(wanted) || wanted.startsWith(title);
    })
  );
  if (prefix) return { section: prefix, tier: "prefix" };

  const contains = sole(
    candidates.filter((s) => {
      const title = normalize(s.title);
      return title.includes(wanted) || wanted.includes(title);
    })
  );
  if (contains) return { section: contains, tier: "contains" };

  // Last tier: shared content words. "student achievement" against "Student
  // Achievement and Assessment" scores 2 and wins outright; a title sharing one
  // incidental word with another title that shares two does not tie with it.
  const scored = candidates
    .map((section) => ({
      section,
      score: contentWords(section.title).filter((w) => wantedWords.has(w)).length,
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scored.length === 0) return null;
  if (scored.length > 1 && scored[1].score === scored[0].score) return null;
  return { section: scored[0].section, tier: "overlap" };
}

/**
 * The section an item lands in when the hint matches nothing.
 *
 * Tries the district's configured landing section by title, then the last
 * section the sender may write to. Never creates a section: adding one to a
 * meeting is a structural change to posted notice, and an email is not the
 * place that decision gets made.
 */
export function fallbackSection<T extends MatchableSection>(
  configuredTitle: string | null | undefined,
  candidates: T[]
): T | null {
  if (candidates.length === 0) return null;
  const configured = matchSection(configuredTitle, candidates);
  if (configured) return configured.section;
  return candidates[candidates.length - 1];
}
