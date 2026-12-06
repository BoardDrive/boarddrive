import type { HelpTopic } from "@/lib/help/types";

/**
 * Ranking for the help corpus.
 *
 * Three callers depend on this: the FAQ list on /help, the help panel (client
 * side, on every keystroke), and — the demanding one — the AI ask route, which
 * uses the ranking to decide which topics the model is allowed to see. That
 * last use is why recall matters at least as much as precision: a topic that
 * doesn't rank is a topic the model cannot cite, and the user gets "that isn't
 * covered" for a question the corpus actually answers.
 *
 * People type whole questions ("how do I stop a board member seeing a draft?"),
 * not keywords, so before scoring anything we:
 *
 *  - normalise (lowercase, drop punctuation, fold apostrophes)
 *  - drop stopwords, which otherwise match every body and mean nothing
 *  - hold question words aside as *weak* terms: they score when they hit
 *    ("who can see private content") but never decide whether a topic qualifies
 *  - stem, so "publishing" finds "publish" and "attachments" finds "attachment"
 *
 * Matching is then against four fields per topic, strongest first: title,
 * curated keywords, `phrasings` (whole questions a user might type — see
 * HelpTopic), and body text.
 */

/** Pure noise: matches everywhere, means nothing. Removed from both sides. */
const STOPWORDS = new Set([
  "a", "about", "again", "all", "am", "an", "and", "any", "anything", "are", "as", "at", "be", "been",
  "being", "both", "but", "by", "did", "do", "does", "doing", "done", "each", "either", "else", "even",
  "ever", "every", "for", "from", "had", "has", "have", "he", "her", "here", "hers", "him", "his", "i",
  "if", "im", "in", "into", "is", "isnt", "it", "its", "ive", "just", "know", "let", "like", "me",
  "might", "mine", "more", "most", "much", "must", "no", "nothing", "now", "of", "off", "on", "once",
  "one", "only", "or", "other", "our", "ours", "out", "own", "please", "put", "same", "she", "so",
  "some", "still", "such", "than", "that", "thats", "the", "their", "theirs", "them", "then", "there",
  "these", "they", "thing", "things", "this", "those", "through", "too", "us", "very", "was", "were",
  "with", "would", "you", "your", "yours",
]);

/**
 * Question and modal words. They discriminate in this corpus ("who can see
 * private content", "where attachments are stored") so they still score, but
 * they never count toward the coverage requirement — otherwise "how do I..."
 * would penalise every topic whose body happens not to contain "how".
 */
const WEAK_TERMS = new Set([
  "arent", "can", "cannot", "cant", "could", "couldnt", "dont", "doesnt", "didnt", "how", "need",
  "needs", "possible", "should", "want", "wants", "way", "ways", "what", "whats", "when", "where",
  "which", "who", "whom", "whose", "why", "will", "wont",
]);

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/['‘’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Collapses a doubled final consonant left by suffix stripping ("stopp" → "stop"). */
function undouble(word: string): string {
  if (word.length > 3 && /([bdgklmnprt])\1$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * Deliberately crude stemming — enough to fold plurals and verb endings, not a
 * real Porter implementation. Correctness here means *consistency*: both the
 * query and the corpus go through it, so "vote"/"votes"/"voted"/"voting" only
 * have to land on the same key, not on a real word.
 */
export function stemWord(word: string): string {
  let w = word;

  if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(?:ch|sh|ss|x|z)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") && !w.endsWith("us")) w = w.slice(0, -1);

  if (w.length > 5 && w.endsWith("ing")) w = undouble(w.slice(0, -3));
  else if (w.length > 4 && w.endsWith("ed") && !w.endsWith("eed")) w = undouble(w.slice(0, -2));

  // Fold the silent "e" so the stripped forms above meet the base word:
  // "voting" → "vot" has to find "vote".
  if (w.length > 3 && w.endsWith("e")) w = w.slice(0, -1);

  return w;
}

function tokenize(text: string): string[] {
  const normalized = normalize(text);
  if (!normalized) return [];
  return normalized
    .split(" ")
    .filter((t) => t && !STOPWORDS.has(t))
    .map(stemWord);
}

function tokenSet(text: string): Set<string> {
  return new Set(tokenize(text));
}

export interface HelpQuery {
  /** Terms that decide whether a topic qualifies at all. */
  strong: string[];
  /** Question/modal words: they add score, they never gate. */
  weak: string[];
  /** Normalised query, for whole-phrase bonuses. */
  phrase: string;
}

export function parseHelpQuery(query: string): HelpQuery {
  const phrase = normalize(query);
  const strong: string[] = [];
  const weak: string[] = [];
  const seen = new Set<string>();

  for (const raw of phrase.split(" ")) {
    if (!raw || STOPWORDS.has(raw)) continue;
    const stemmed = stemWord(raw);
    if (seen.has(stemmed)) continue;
    seen.add(stemmed);
    (WEAK_TERMS.has(raw) ? weak : strong).push(stemmed);
  }

  return { strong, weak, phrase };
}

interface TopicIndex {
  titleTokens: Set<string>;
  titleText: string;
  keywordTokens: Set<string>;
  keywordText: string;
  keywordPhrases: Set<string>;
  phrasingTokens: Set<string>;
  phrasingText: string;
  /** One token set per phrasing, so a phrasing can be checked as a whole. */
  phrasingSets: Set<string>[];
  bodyTokens: Set<string>;
}

/** Topics are module-level constants, so this index is built once per topic. */
const indexCache = new WeakMap<HelpTopic, TopicIndex>();

function indexOf(topic: HelpTopic): TopicIndex {
  const cached = indexCache.get(topic);
  if (cached) return cached;

  const keywordText = topic.keywords.join(" ");
  const phrasings = topic.phrasings ?? [];
  const index: TopicIndex = {
    titleTokens: tokenSet(topic.title),
    titleText: normalize(topic.title),
    keywordTokens: tokenSet(keywordText),
    keywordText: normalize(keywordText),
    keywordPhrases: new Set(topic.keywords.map((k) => normalize(k))),
    phrasingTokens: tokenSet(phrasings.join(" ")),
    phrasingText: phrasings.map((p) => normalize(p)).join(" | "),
    phrasingSets: phrasings.map((p) => tokenSet(p)),
    bodyTokens: tokenSet(topic.body),
  };
  indexCache.set(topic, index);
  return index;
}

const W_TITLE = 26;
const W_KEYWORD = 16;
const W_PHRASING = 12;
const W_BODY = 3;
/** Question words count, but at a quarter weight — they are context, not intent. */
const WEAK_FACTOR = 0.25;
/**
 * At or below this many strong terms the query reads as keywords, so every one
 * must match — that is what keeps "publish packet" from surfacing every
 * publishing guide. Above it the query reads as a sentence, where insisting on
 * every word is exactly what made long questions return nothing.
 */
const STRICT_TERM_LIMIT = 3;

/** Best field a term hits, and whether that field was more than body text. */
function termScore(term: string, index: TopicIndex): { score: number; strongField: boolean } {
  if (index.titleTokens.has(term)) return { score: W_TITLE, strongField: true };
  if (index.keywordTokens.has(term)) return { score: W_KEYWORD, strongField: true };
  if (index.phrasingTokens.has(term)) return { score: W_PHRASING, strongField: true };
  if (index.bodyTokens.has(term)) return { score: W_BODY, strongField: false };
  return { score: 0, strongField: false };
}

/**
 * Rank one topic against a parsed query. Returns 0 for topics that don't
 * qualify, so callers can filter on `> 0`.
 */
export function scoreHelpTopic(topic: HelpTopic, query: HelpQuery): number {
  const { strong, weak, phrase } = query;

  const index = indexOf(topic);

  // Weak terms are context for the terms around them. On their own ("how do
  // I") they describe every guide in the corpus, which is the same as none —
  // unless the corpus claims that exact string, as "why can't i" does.
  if (strong.length === 0) {
    // A query of pure stopwords ("the a") is not a question at all.
    if (weak.length === 0 || phrase.length < 3) return 0;
    // Exact claims only. A substring check here would hand "how do i" to every
    // topic whose phrasings happen to start that way, which is all of them.
    if (index.titleText === phrase) return 20;
    if (index.keywordPhrases.has(phrase)) return 16;
    return 0;
  }

  let score = 0;
  let matched = 0;
  let anyStrongField = false;

  for (const term of strong) {
    const hit = termScore(term, index);
    if (hit.score === 0) continue;
    score += hit.score;
    matched++;
    if (hit.strongField) anyStrongField = true;
  }

  for (const term of weak) {
    const hit = termScore(term, index);
    if (hit.score === 0) continue;
    score += hit.score * WEAK_FACTOR;
    if (hit.strongField) anyStrongField = true;
  }

  // Question words alone never carry a topic: "how" hitting a title is not an
  // answer to "how do I publish".
  if (matched === 0) return 0;
  // Nor is a topic that only shares body words with the query — that is a
  // coincidence. Something has to match a title, a keyword, or a phrasing.
  if (!anyStrongField) return 0;

  const required =
    strong.length <= STRICT_TERM_LIMIT ? strong.length : Math.ceil(strong.length / 2);
  if (matched < required) return 0;
  // Partial coverage still ranks, just below a topic that covered everything.
  score *= 0.55 + 0.45 * (matched / strong.length);

  // A phrasing that contains every strong term is strong evidence: someone
  // wrote down this question next to this answer. Deliberately worth less than
  // a title term, though — a phrasing is one author's guess at the wording, and
  // it should not outrank the topic that is literally named after the query.
  if (index.phrasingSets.some((set) => strong.every((t) => set.has(t)))) {
    score += 22;
  } else if (strong.length > STRICT_TERM_LIMIT) {
    // Partial overlap only breaks ties for sentences. On a two-word search the
    // title and keyword weights are the better signal, and letting a half-
    // matched phrasing outweigh them is how "consent agenda" ends up on the
    // guide about generating a consent *motion*.
    let bestOverlap = 0;
    for (const set of index.phrasingSets) {
      const hits = strong.filter((t) => set.has(t)).length;
      bestOverlap = Math.max(bestOverlap, hits / strong.length);
    }
    if (bestOverlap >= 0.5) score += Math.round(20 * bestOverlap);
  }

  // A curated keyword that IS the whole query is deliberate authoring: someone
  // decided this search term belongs to this topic.
  if (index.keywordPhrases.has(phrase)) score += 12;

  // Whole-query substring: "board packet" typed verbatim beats two loose words.
  if (phrase.includes(" ")) {
    if (index.titleText.includes(phrase)) score += 20;
    else if (index.phrasingText.includes(phrase)) score += 14;
    else if (index.keywordText.includes(phrase)) score += 10;
  }

  return Math.round(score);
}

/** Score and sort topics for a free-text query. Empty query returns the input order. */
export function rankHelpTopics(topics: HelpTopic[], query: string): HelpTopic[] {
  if (!query.trim()) return topics;
  const parsed = parseHelpQuery(query);
  if (parsed.strong.length === 0 && parsed.weak.length === 0) return [];

  return topics
    .map((topic) => ({ topic, score: scoreHelpTopic(topic, parsed) }))
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score || a.topic.title.localeCompare(b.topic.title))
    .map((r) => r.topic);
}
