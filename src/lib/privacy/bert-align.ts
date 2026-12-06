/**
 * The pure half of the in-process name detector (./bert-names.ts): cutting text
 * into chunks the model can take, and mapping its wordpiece labels back to
 * character spans. No model here, so all of it is unit-tested.
 *
 * Both exist because the transformers.js token-classification pipeline does
 * neither. It truncates silently at the model's 512-token limit — a long
 * attachment would lose every name past roughly its first page, with nothing
 * in the output saying so — and it returns no character offsets.
 */

import type { NameSpan } from "./names";

/** ~1,000 characters is ~250–350 wordpieces: under 512 with room for odd text. */
const CHUNK_CHARS = 1_000;

/** One token as the pipeline returns it with `ignore_labels: []`. */
export interface BertToken {
  entity: string;
  word: string;
  index: number;
}

/** Cut at a sentence end or newline before the limit, else at whitespace. */
export function chunkForBert(text: string): Array<{ offset: number; text: string }> {
  const out: Array<{ offset: number; text: string }> = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + CHUNK_CHARS);
    if (end < text.length) {
      const window = text.slice(start, end);
      const sentence = Math.max(window.lastIndexOf(". "), window.lastIndexOf("\n"));
      const space = window.lastIndexOf(" ");
      const cut = sentence > CHUNK_CHARS / 2 ? sentence + 1 : space > 0 ? space : window.length;
      end = start + cut;
    }
    out.push({ offset: start, text: text.slice(start, end) });
    start = end;
  }
  return out;
}

/**
 * Map each wordpiece back to the text, in order, and return the person spans.
 * The model is cased and its tokenizer keeps accents, so a piece is found
 * verbatim; one that is not (an [UNK]) is skipped without moving the cursor.
 */
export function alignPersonSpans(text: string, tokens: BertToken[]): NameSpan[] {
  const spans: NameSpan[] = [];
  let cursor = 0;
  let open: NameSpan | null = null;
  let lastIndex = -2;
  for (const t of [...tokens].sort((a, b) => a.index - b.index)) {
    const continuation = t.word.startsWith("##");
    const piece = continuation ? t.word.slice(2) : t.word;
    const at = piece ? text.indexOf(piece, cursor) : -1;
    if (at === -1) continue;
    cursor = at + piece.length;

    const isPerson = t.entity.endsWith("-PER");
    const adjacent = t.index === lastIndex + 1;
    lastIndex = t.index;
    // A wordpiece continuing a person word is part of it whatever its own
    // label: the model labels "Okon" B-PER and "##kwo" O often enough.
    if (open && adjacent && (continuation || (isPerson && t.entity.startsWith("I-")))) {
      open.end = cursor;
      continue;
    }
    if (open) spans.push(open);
    open = isPerson ? { start: at, end: cursor } : null;
  }
  if (open) spans.push(open);
  return mergeAdjacent(text, spans.map((s) => toWordBounds(text, s)));
}

// Letters, digits and hyphens. Apostrophes are left out so "Okonkwo's" stays
// "Okonkwo" (which the roster can match); mergeAdjacent rejoins "O'Connell".
const WORD_CHAR = /[\p{L}\p{M}\p{N}-]/u;

/**
 * The model sometimes labels a name from a middle wordpiece on ("Etx" O,
 * "##eberria" I-PER), which leaves "xeberria" — a fragment no roster entry can
 * match, so a board member's surname would be redacted. Widen to whole words.
 */
function toWordBounds(text: string, span: NameSpan): NameSpan {
  let { start, end } = span;
  while (start > 0 && WORD_CHAR.test(text[start - 1])) start--;
  while (end < text.length && WORD_CHAR.test(text[end])) end++;
  return { start, end };
}

/** Join spans split only by ". ", a space or an apostrophe: "Ms. Flynn", "O'Connell". */
function mergeAdjacent(text: string, spans: NameSpan[]): NameSpan[] {
  const out: NameSpan[] = [];
  for (const s of [...spans].sort((a, b) => a.start - b.start)) {
    const prev = out[out.length - 1];
    if (prev && s.start <= prev.end + 2 && /^[\s.'’]*$/.test(text.slice(prev.end, s.start))) {
      prev.end = Math.max(prev.end, s.end);
    } else {
      out.push({ ...s });
    }
  }
  return out;
}

/**
 * Words that start a sentence without making it worth a model pass: function
 * words, and the verbs and nouns agenda and memo sentences open with. A
 * capitalized first word NOT on this list keeps the sentence — that is what
 * keeps "Hope was absent three days" (the case the model is best at and a
 * dictionary cannot do) going to the model.
 */
const COMMON_OPENERS = new Set(
  (
    "a an the this that these those there here it its we our they their you your he she his her " +
    "i in on at for to of from by with without as about after before during until since while " +
    "and but or nor so yet if when where whether because although though unless once " +
    "all any each every some no none both either neither most many more much few several other " +
    // "will" and "may" are left out on purpose: they open sentences as names
    // ("May was absent") exactly where the model beats the dictionary.
    "is are was were be been would shall should can could might must do does did has have had " +
    "not also only however therefore additionally further furthermore finally first second third next then " +
    "please approve approval approved adopt adoption accept authorize authorization review reviewed " +
    "report reports discussion discuss motion resolution recommendation recommended recommend " +
    "consent public board district staff students student parents teachers members committee " +
    "funding revenues expenditures expenses copies questions participation enrollment " +
    "overall construction salary substitute attendance chronic state federal local annual monthly " +
    "new current prior previous last total"
  ).split(" ")
);

const WORD = /\p{L}[\p{L}\p{M}'’-]*/gu;
const STARTS_UPPER = /^\p{Lu}/u;

/**
 * True when a sentence may hold a name the model could find: a capitalized
 * word after the first, or a capitalized first word that is not a common
 * opener. A sentence with neither — most of a board packet — has nothing for
 * a cased model to look at; the dictionary pass still reads it.
 */
export function sentenceNeedsModel(sentence: string): boolean {
  const words = sentence.match(WORD);
  if (!words) return false;
  if (words.slice(1).some((w) => STARTS_UPPER.test(w))) return true;
  return STARTS_UPPER.test(words[0]) && !COMMON_OPENERS.has(words[0].toLowerCase());
}

/** Sentence ranges: cut after . ! ? followed by whitespace, and at line breaks. */
function sentenceRanges(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  const boundary = /[.!?]+(?=\s)|\n+/g;
  let start = 0;
  for (const m of text.matchAll(boundary)) {
    const end = m.index + m[0].length;
    if (end > start) out.push({ start, end });
    start = end;
  }
  if (start < text.length) out.push({ start, end: text.length });
  return out;
}

/**
 * The chunks to send the model: for text longer than one chunk, only the
 * sentences sentenceNeedsModel keeps, consecutive ones joined up to the chunk
 * size. Offsets index `text`, so the
 * spans found in a chunk shift back exactly as with chunkForBert.
 */
export function chunkNeedingModel(text: string): Array<{ offset: number; text: string }> {
  // Text that fits in one chunk is one model call either way, so it goes whole:
  // filenames and short fields keep every name the model can find, lowercase
  // ones included. Filtering only pays on long documents.
  if (text.length <= CHUNK_CHARS) return chunkForBert(text);
  const out: Array<{ offset: number; text: string }> = [];
  let group: { start: number; end: number } | null = null;
  const flush = () => {
    if (!group) return;
    for (const part of chunkForBert(text.slice(group.start, group.end))) {
      out.push({ offset: part.offset + group.start, text: part.text });
    }
    group = null;
  };
  for (const r of sentenceRanges(text)) {
    if (!sentenceNeedsModel(text.slice(r.start, r.end))) {
      flush();
      continue;
    }
    if (group && r.end - group.start <= CHUNK_CHARS) group.end = r.end;
    else {
      flush();
      group = { ...r };
    }
  }
  flush();
  return out;
}
