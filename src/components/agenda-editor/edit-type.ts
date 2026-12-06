/**
 * Named type hierarchy for the agenda construction list (not immersive view).
 *
 * Absolute rem at the default root (16px). A± scales rem via `<html>` font-size
 * — same preference as immersive, no separate TYPE_SCALE. Densities stay UI-
 * scan sized (16/14/12/10), deliberately smaller than READING_TYPE.
 */
export const EDIT_TYPE = {
  /** Section title (input / span) — 16px. */
  sectionTitle: 1,
  /** Numbered letter badge on the section row — 18px. */
  sectionBadge: 1.125,
  /** Item title in a sortable row — 16px. */
  itemTitle: 1,
  /** Description / motion plain-text preview — 14px. */
  preview: 0.875,
  /** Tile labels (DESCRIPTION:) and attachment count pills — 12px. */
  meta: 0.75,
  /** PUBLIC / PRIVATE / DRAFT / READY pill labels — 10px. */
  pill: 0.625,
  /** “+” on the add-section divider — 20px. */
  addDivider: 1.25,
  /** Dashed add / drop rows — 16px. */
  dropRow: 1,
} as const;

export type EditTypeRole = keyof typeof EDIT_TYPE;

/** `font-size` rem string for an edit-list role (A± is on `<html>`). */
export function editSize(role: EditTypeRole): string {
  return `${EDIT_TYPE[role]}rem`;
}
