/**
 * Whether a minutes row's notes, or the agenda description, are the notes.
 *
 * An item or section with no notes of its own shows — and exports — its
 * public description, so the secretary starts from the agenda text instead of
 * a blank field. That fallback has to stop the moment she writes the field,
 * INCLUDING when what she writes is nothing: deleting the description is a
 * decision that these minutes say nothing here.
 *
 * The two cases are already told apart in storage. `notes` is `""` until a
 * person writes it (the column default, and what Minutes Mode sends while the
 * field is untouched); the rich-text editor never emits `""` — an emptied
 * editor is `<p></p>`. So "written" means "not the empty string", NOT "has
 * visible text". Testing for visible text is what used to put a deleted
 * description back into the export.
 *
 * Plain module — safe for client components and the .docx builder alike.
 */

/** True once someone has written the notes field, even to empty it. */
export function notesWritten(stored: string | null | undefined): boolean {
  return (stored ?? "").trim() !== "";
}

function hasText(html: string | null | undefined): boolean {
  return (html ?? "").replace(/<[^>]+>/g, "").trim().length > 0;
}

/**
 * The notes to show or print: what was written if anything was, otherwise
 * the description when it has text, otherwise "".
 */
export function resolveNotes(
  stored: string | null | undefined,
  description: string | null | undefined,
): string {
  if (notesWritten(stored)) return (stored ?? "").trim();
  return hasText(description) ? (description ?? "").trim() : "";
}
