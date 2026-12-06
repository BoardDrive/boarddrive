/**
 * Person-name detection.
 *
 * Names are the one class of student PII that regex cannot reach, so this sits
 * alongside ./patterns.ts behind the same redaction seam.
 *
 * IMPORTANT FRAMING: the per-attachment AI consent gate is the primary control
 * for names. This detector is defense-in-depth over content a human already
 * affirmatively approved for sending. That is why a lexicon-assisted detector
 * is an acceptable default — its misses are not catastrophic. If this were the
 * only thing protecting names it would need to be far stronger, and the
 * NameDetector interface exists so the backend can be swapped without touching
 * any caller.
 */

import type nlpType from "compromise";
import { fetchBertPeople, preloadBertModel, warmBertModel } from "./bert-names";
import { fetchRemotePeople } from "./remote-names";

type Nlp = typeof nlpType;

/**
 * compromise and the ~200k-name dictionary are loaded on first use, never at
 * import. Both are heavy to load (compromise builds its whole English lexicon
 * as it is imported; the dictionary is 1.7 MB of source), and this module is
 * reachable from every route that imports the `@/ee` barrel, which re-exports
 * redactPii, whether or not that route ever redacts anything. Loading them
 * at import made each of those routes pay for them on every cold start.
 *
 * A failed load rejects, which rejects detect() and so redactPii: redaction
 * still fails closed.
 */
let nlpLoad: Promise<Nlp> | null = null;
function loadNlp(): Promise<Nlp> {
  nlpLoad ??= import("compromise").then((m) => m.default);
  nlpLoad.catch(() => {
    nlpLoad = null; // a later call may retry
  });
  return nlpLoad;
}

let nlpWithNamesLoad: Promise<Nlp> | null = null;
/** compromise with the name dictionary added (once per process). */
function loadNlpWithNames(): Promise<Nlp> {
  nlpWithNamesLoad ??= Promise.all([loadNlp(), import("./name-lexicon.data")]).then(
    ([nlp, data]) => {
      addNameLexicon(nlp, data.LEXICON_FIRST_NAMES, data.LEXICON_LAST_NAMES);
      return nlp;
    }
  );
  nlpWithNamesLoad.catch(() => {
    nlpWithNamesLoad = null;
  });
  return nlpWithNamesLoad;
}

export interface NameSpan {
  start: number;
  end: number;
}

export interface NameDetector {
  /**
   * `allowList` may be a promise so a caller can start detection before its
   * roster read finishes; a detector with slow work of its own starts that
   * first.
   */
  detect(text: string, allowList: string[] | Promise<string[]>): Promise<NameSpan[]>;
}

// Words that, when they follow a detected "name", mean it was almost certainly
// a building, not a person. Empirically, compromise tags the "Lincoln" in
// "Lincoln Elementary" as a person — exactly the kind of false positive that
// would corrupt an otherwise clean agenda summary.
const INSTITUTION_FOLLOWERS = new Set([
  "elementary",
  "middle",
  "high",
  "school",
  "academy",
  "center",
  "centre",
  "college",
  "university",
  "district",
  "campus",
  "library",
  "stadium",
  "field",
  "gymnasium",
  "auditorium",
  "hall",
  "park",
  "township",
  "county",
  "avenue",
  "street",
  "road",
  "drive",
  "boulevard",
]);

/** Trailing punctuation compromise includes in a span (e.g. "Marcus Ellery,"). */
function trimSpan(text: string, start: number, end: number): NameSpan | null {
  let s = start;
  let e = end;
  while (e > s && /[\s.,;:!?)'"\]]/.test(text[e - 1])) e--;
  while (s < e && /[\s(['"[]/.test(text[s])) s++;
  return e > s ? { start: s, end: e } : null;
}

/** The word immediately after a span, lowercased. */
function nextWord(text: string, end: number): string {
  const rest = text.slice(end, end + 40);
  const m = rest.match(/^[\s,]*([A-Za-z]+)/);
  return m ? m[1].toLowerCase() : "";
}

/**
 * Absorb a following possessive surname.
 *
 * compromise tags only "Marcus" in "Marcus Ellery's placement" — it reads the
 * possessive as a separate construction — which would leave the surname sitting
 * in the text next to a redaction placeholder. Extend the span over a following
 * capitalized token when that token carries a possessive, which is specific
 * enough not to swallow ordinary capitalized words.
 */
function extendOverPossessive(text: string, span: NameSpan): NameSpan {
  const m = text.slice(span.end).match(/^\s+([A-Z][A-Za-z-]+)(?='s\b|'\B|’s\b)/);
  if (!m) return span;
  return { start: span.start, end: span.end + m[0].length };
}

function normalize(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

// Titles compromise folds into the person span — it returns "Superintendent
// Dana Whitfield", not "Dana Whitfield". Stripping them makes the span match
// the roster and keeps the title readable in the output when we do redact.
const TITLE_PREFIX =
  /^(?:the\s+)?(?:superintendent|asst\.?|assistant|deputy|interim|acting|principal|dr\.?|doctor|mr\.?|mrs\.?|ms\.?|miss|prof\.?|professor|board\s+president|president|vice\s+president|secretary|treasurer|director|coordinator|supervisor|chief|officer|sgt\.?|officer)\s+/i;

function stripTitles(text: string, span: NameSpan): NameSpan {
  let { start } = span;
  for (;;) {
    const slice = text.slice(start, span.end);
    const m = slice.match(TITLE_PREFIX);
    if (!m) break;
    start += m[0].length;
    if (start >= span.end) return span;
  }
  return { start, end: span.end };
}

// Leading words a detector can fold into a person span that are never part of
// the name. spaCy returns "Contact Okonkwo" for "Contact Okonkwo before
// releasing records…", which matched neither the roster name nor its surname,
// so a board member's surname was redacted. These tags come from compromise's
// reading of the sentence, not its dictionary: an imperative verb, a
// preposition, a determiner. A bare verb or noun tag is deliberately absent —
// compromise reads the "Hope" in "Hope Okonkwo was absent" as a verb, and
// stripping it would let a student who shares a board member's surname through
// whole.
const NON_NAME_LEAD_TAGS = ["Imperative", "Preposition", "Determiner", "Conjunction", "Adverb"];

interface TaggedTerm {
  start: number;
  end: number;
  tags: string[];
}

/**
 * The span minus any leading words compromise reads as non-name words, used
 * only to decide whether the span is an allowlisted person. What gets redacted
 * is still the original span.
 */
function stripNonNameLead(span: NameSpan, terms: TaggedTerm[]): NameSpan {
  let { start } = span;
  for (;;) {
    const term = terms.find((t) => t.start === start && t.end < span.end);
    if (!term) break;
    if (term.tags.includes("Person")) break;
    if (!term.tags.some((tag) => NON_NAME_LEAD_TAGS.includes(tag))) break;
    const next = terms.find((t) => t.start >= term.end);
    if (!next || next.start >= span.end) break;
    start = next.start;
  }
  return { start, end: span.end };
}

/** True when an allowlisted full name sits inside this span, on word bounds. */
function containsAllowedName(value: string, allowed: Set<string>): boolean {
  for (const name of allowed) {
    if (!name.includes(" ")) continue; // single tokens handled by allowedParts
    if (value === name) return true;
    const idx = value.indexOf(name);
    if (idx === -1) continue;
    const before = idx === 0 ? " " : value[idx - 1];
    const after = idx + name.length >= value.length ? " " : value[idx + name.length];
    if (/\s/.test(before) && /\s/.test(after)) return true;
  }
  return false;
}

/**
 * Default backend: `compromise`, optionally joined by second candidate
 * sources (the in-process BERT model — see ./bert-names.ts — and, while it is
 * still configured, the spaCy service in ./remote-names.ts).
 *
 * `compromise` is lexicon-assisted, not statistical NER: good on common US
 * given names, weak on names outside its dictionary. A statistical model
 * reads sentence context and catches many of those. They miss DIFFERENT
 * names, so their candidates are unioned and then pass through the same
 * filtering below — a second source can only add redactions, and the roster
 * allow-list and institution filter still decide what survives.
 */
export class CompromiseNameDetector implements NameDetector {
  /**
   * @param extraCandidates Additional raw person spans over the same text.
   *   Must resolve rather than throw when unavailable — it is an addition to
   *   `compromise`, which always runs.
   */
  constructor(
    private readonly extraCandidates?: (text: string) => Promise<NameSpan[]>,
    /** How to get compromise; getNameDetector() passes the one with the name dictionary. */
    private readonly nlpLoader: () => Promise<Nlp> = loadNlp
  ) {}

  async detect(input: string, allowList: string[] | Promise<string[]>): Promise<NameSpan[]> {
    if (!input) return [];

    // Staff name files after their subject with underscores
    // ("Jennifer_Smith_complaint"), and compromise reads an underscore-joined
    // run as one token — so the name was never seen and the filename was stored
    // verbatim. Scanning with underscores as spaces fixes that without moving
    // any offset: the swap is one character for one, so every span below still
    // indexes the caller's original text.
    const text = input.replace(/_/g, " ");

    // Start the remote call before anything else. The roster read below
    // yields to the event loop, which is what lets the request actually go
    // out; compromise's pass after it is synchronous CPU and would not.
    const extra = this.extraCandidates?.(text) ?? Promise.resolve([]);
    const nlpReady = this.nlpLoader();

    const allowed = new Set((await allowList).map(normalize).filter(Boolean));
    // Also index the individual words of allowlisted names, so a lone surname
    // ("Whitfield" after "Superintendent Dana Whitfield was introduced") is
    // still recognized as a known board/staff member rather than redacted.
    const allowedParts = new Set<string>();
    for (const name of allowed) {
      for (const part of name.split(" ")) {
        if (part.length > 2) allowedParts.add(part);
      }
    }

    const nlp = await nlpReady;
    const doc = nlp(text);
    const people = doc.people().json({ offset: true }) as Array<{
      offset?: { start: number; length: number };
    }>;
    // Per-word tags in context, read only when a candidate needs the
    // allow-list check below — most texts have no candidates at all.
    let terms: TaggedTerm[] | null = null;
    const taggedTerms = (): TaggedTerm[] => {
      terms ??= (
        doc.terms().json({ offset: true }) as Array<{
          offset?: { start: number; length: number };
          terms?: Array<{ tags?: string[] }>;
        }>
      ).flatMap((t) =>
        t.offset
          ? [{ start: t.offset.start, end: t.offset.start + t.offset.length, tags: t.terms?.[0]?.tags ?? [] }]
          : []
      );
      return terms;
    };
    const candidates: NameSpan[] = people.flatMap((p) =>
      p.offset ? [{ start: p.offset.start, end: p.offset.start + p.offset.length }] : []
    );
    candidates.push(...(await extra));

    const spans: NameSpan[] = [];
    for (const candidate of candidates) {
      const trimmed = trimSpan(text, candidate.start, candidate.end);
      if (!trimmed) continue;

      const raw = stripTitles(text, trimmed);
      const value = normalize(text.slice(raw.start, raw.end));
      if (!value) continue;

      // Board members, administrators, and staff must never be redacted —
      // minutes exist to record who moved, seconded, and voted, and the
      // minutes prompts are already exempt from the PII guard for this reason.
      if (allowed.has(value) || allowedParts.has(value)) continue;
      if (containsAllowedName(value, allowed)) continue;
      if (allowed.size > 0) {
        const lead = stripNonNameLead(raw, taggedTerms());
        if (lead.start !== raw.start) {
          const leadValue = normalize(text.slice(lead.start, lead.end));
          if (allowed.has(leadValue) || allowedParts.has(leadValue)) continue;
          if (containsAllowedName(leadValue, allowed)) continue;
        }
      }

      // Drop institution names misread as people.
      if (INSTITUTION_FOLLOWERS.has(nextWord(text, raw.end))) continue;

      spans.push(extendOverPossessive(text, raw));
    }

    return spans;
  }
}

/**
 * Teach compromise ~200k first names and surnames from the SSA and Census
 * lists (./name-lexicon.data.ts, generated by scripts/build-name-lexicon.ts).
 * It finds names only through its dictionary, and these are the ones it lacks:
 * in the pii-eval harness this took it from 32% to 69% of student names, and
 * unlike a model it works on lowercase text and lone surnames. Ordinary words
 * that are also names (Grant, Hope, Office) were left out when the list was
 * built.
 *
 * compromise has one global model, so this runs once per process, when the
 * detector is first used — not at import, which every route that merely
 * imports redaction would otherwise pay for.
 *
 * The names are written straight into compromise's lexicon (word → tag)
 * rather than through nlp.addWords(): for single words the two give identical
 * results — checked over every pii-eval case — and addWords spent ~1.1s of a
 * cold start working out expansions a name does not have. If a compromise
 * upgrade moves the lexicon, this falls back to addWords rather than silently
 * adding nothing.
 */
type CompromiseModel = { one?: { lexicon?: Record<string, string | string[]> } };

function addNameLexicon(nlp: Nlp, LEXICON_FIRST_NAMES: string, LEXICON_LAST_NAMES: string): void {
  const started = Date.now();
  const lexicon = (nlp.model() as CompromiseModel).one?.lexicon;
  if (!lexicon) {
    const words: Record<string, string> = {};
    for (const name of LEXICON_FIRST_NAMES.split(" ")) words[name] = "FirstName";
    for (const name of LEXICON_LAST_NAMES.split(" ")) words[name] ??= "LastName";
    nlp.addWords(words);
  } else {
    // A name in both lists keeps its first-name tag: compromise's pairing rules
    // (a capitalized word after a FirstName) then still find the surname.
    for (const name of LEXICON_FIRST_NAMES.split(" ")) lexicon[name] ??= "FirstName";
    for (const name of LEXICON_LAST_NAMES.split(" ")) lexicon[name] ??= "LastName";
  }
  console.log(`[privacy/names] name dictionary added in ${Date.now() - started}ms`);
}

let cached: NameDetector | null = null;

export function getNameDetector(): NameDetector {
  if (!cached) {
    // Start the model's file reads before the dictionary's CPU work.
    preloadBertModel();
    void loadNlpWithNames().catch(() => {}); // detect() awaits it and surfaces any failure
    cached = new CompromiseNameDetector(
      async (text) => (await Promise.all([fetchBertPeople(text), fetchRemotePeople(text)])).flat(),
      loadNlpWithNames
    );
  }
  return cached;
}

/**
 * Get the whole name pass ready on this instance: the dictionary added and the
 * model loaded (or given up on). For the upload warm-up, which has the seconds
 * a person spends choosing a file to spend; a request's own wait is capped.
 */
export async function warmNameDetector(): Promise<{ model: boolean }> {
  getNameDetector();
  const [, model] = await Promise.all([loadNlpWithNames(), warmBertModel()]);
  return { model };
}
