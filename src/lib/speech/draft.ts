/**
 * Folding a live dictation session back into a field the user is also typing
 * in.
 *
 * Kept separate from `dictation.ts` — and from the component that renders it —
 * because it is the one part of voice input with rules worth pinning down, and
 * the only part that can be tested without a browser. `dictation.ts` talks to
 * the Web Speech API; `use-dictation.ts` owns a session's lifecycle; this
 * decides what the box should say at any instant.
 *
 * Three strings meet here:
 *
 *  - **base** — what was in the field when the microphone opened. Dictation
 *    appends to it rather than replacing it, so someone who typed half a
 *    sentence and then decided to speak the rest keeps the half they typed.
 *  - **final** — settled transcript, accumulated across the session.
 *  - **interim** — the tail the engine is still revising. It is shown, not
 *    stored: every caller re-renders from `final` once the engine settles, and
 *    a word that changes under the caret is the whole point of interim results.
 *
 * Whitespace is normalized on the spoken halves only. Chrome hands back
 * transcript fragments with inconsistent leading spaces — concatenating them
 * raw yields `"open the agenda  and  publish it"` — but the base is the user's
 * own typing and is left exactly as they left it, minus a trailing space that
 * would double up against the first spoken word.
 */

export interface DictatedTextInput {
  /** Field contents at the moment the session started. */
  base: string;
  /** Settled transcript so far. */
  final: string;
  /** The tail still being revised. Pass "" when the engine has settled. */
  interim: string;
  /**
   * Hard ceiling, matching whatever the field itself enforces. Past it the
   * text stops growing: an `<input maxLength>` caps typing but does nothing
   * about a value set programmatically, so a long dictation would otherwise
   * sail past a limit the server then rejects.
   */
  maxChars?: number;
}

export function composeDictatedText({
  base,
  final,
  interim,
  maxChars,
}: DictatedTextInput): string {
  const spoken = [final, interim]
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");

  const head = base.replace(/\s+$/, "");
  const joined = head && spoken ? `${head} ${spoken}` : head || spoken;

  return maxChars !== undefined && joined.length > maxChars
    ? joined.slice(0, maxChars)
    : joined;
}
