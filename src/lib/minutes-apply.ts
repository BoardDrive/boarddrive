/**
 * Putting an AI Minutes version into an item's notes — the Replace / Append
 * buttons in the AI Minutes drawer. Pure, so the one thing that writes into
 * the secretary's own notes is tested without a browser.
 */
export type ApplyMode = "replace" | "append";

/** Plain AI text as the notes editor's HTML: one paragraph, escaped. */
export function versionHtml(text: string): string {
  const escaped = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return `<p>${escaped}</p>`;
}

/** Whether notes HTML holds any actual text (an empty editor is "<p></p>"). */
export function hasText(html: string): boolean {
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim().length > 0;
}

/** The item's notes after putting a version in: in place of them, or after. */
export function notesWithVersion(current: string, text: string, mode: ApplyMode): string {
  const added = versionHtml(text);
  if (mode === "replace" || !hasText(current)) return added;
  return `${current}${added}`;
}


/**
 * A Motion field after putting an AI motion quote in: in place of what is
 * there, or after it on the same line. `current` is what the field shows,
 * including its fallback (the agenda's proposed motion), so Append adds to the
 * words on screen rather than silently dropping them.
 */
export function motionWithQuote(current: string, text: string, mode: ApplyMode): string {
  const kept = current.trim();
  if (mode === "replace" || !kept) return text.trim();
  return `${kept} ${text.trim()}`;
}
