/**
 * Turning a dictation session's transcript into text typed into a rich-text
 * field at the caret.
 *
 * The engine (`dictation.ts`) hands back the whole session so far on every
 * update — `final` settled, `interim` still being revised. The field only ever
 * receives settled text, and only the part it has not received yet, so what is
 * written here has to be stable: the text for a longer transcript must start
 * with the text for a shorter one, or the next chunk would be computed against
 * words that are no longer there. Collapsing whitespace, trimming and
 * capitalising the first letter all keep that property, which is why those are
 * the only things done.
 *
 * Pure and browser-free so it can be tested; `use-editor-dictation.ts` is the
 * part that talks to the editor.
 */

/** Chrome's fragments arrive with inconsistent spacing. */
export function normalizeSpoken(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Where the session's words land, read once when the microphone opens. */
export interface InsertionContext {
  /** Text in the same paragraph before the insertion point. */
  textBefore: string;
}

/** Ends a sentence: `.` `!` `?` or `:`, optionally followed by a closing quote/bracket. */
const SENTENCE_END = /[.!?:]["'”’)\]]?\s*$/;

/**
 * The text the whole session should have put into the field, separator
 * included: a space when the words land against existing text, and a capital
 * letter when they start a paragraph or follow the end of a sentence. The
 * on-device engine returns lower-case, unpunctuated text, so without this every
 * dictated paragraph would open in lower case.
 */
export function sessionText(ctx: InsertionContext, spoken: string): string {
  const words = normalizeSpoken(spoken);
  if (!words) return "";
  const before = ctx.textBefore;
  const separator = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const startsSentence = before.trim() === "" || SENTENCE_END.test(before);
  const body = startsSentence ? words[0].toUpperCase() + words.slice(1) : words;
  return separator + body;
}

/**
 * What still has to be typed into the field, given what already has been.
 *
 * Normally a suffix of `target`. If the engine ever revises a word it already
 * called final, the prefix no longer matches; the field then keeps what it has
 * and receives the remainder by length, which can repeat or drop a word but
 * never deletes anything the user can see — text already in the document may
 * have been edited since, so it is not this function's to take back.
 */
export function nextChunk(inserted: string, target: string): string {
  if (target.length <= inserted.length) return "";
  return target.slice(inserted.length);
}

/**
 * The grey, not-yet-settled tail shown after the inserted text. It is display
 * only — a decoration, never part of the document — so it is shaped the way
 * the settled text will be: separated from what precedes it, and capitalised
 * if nothing has been inserted yet and it opens a sentence.
 */
export function interimDisplay(
  ctx: InsertionContext,
  inserted: string,
  interim: string
): string {
  const words = normalizeSpoken(interim);
  if (!words) return "";
  return inserted ? ` ${words}` : sessionText(ctx, words);
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}
