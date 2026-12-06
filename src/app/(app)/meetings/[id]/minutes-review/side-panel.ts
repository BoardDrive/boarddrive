/**
 * Where the Minute Maker's meeting player goes: docked in the shelf, or in a
 * panel of its own right of the minutes column. Pure; used by useSideRoom in
 * minutes-drawers.tsx.
 */

/** The side panel's narrowest and widest. */
const SIDE_MIN_PX = 340;
const SIDE_MAX_PX = 440;
/** Clear space either side of the panel. */
export const SIDE_GAP_PX = 16;
/** The minutes column's widest box (max-w-5xl, its md:px-6 padding included). */
const COLUMN_MAX_PX = 1024;
/** The narrowest the column's text is squeezed to for the panel, and the
 *  column's padding (md:px-6, both sides) around it. */
const COLUMN_MIN_TEXT_PX = 860;
const COLUMN_PAD_PX = 48;

/**
 * The width of the player's side panel, or null to keep it in the shelf.
 *
 * The page sets aside a strip right of the minutes column for it (the CSS
 * variable `--minutes-side-reserve`, which `data-side-area` pads by) and the
 * column re-centres in what is left — so it appears whenever the column can
 * keep COLUMN_MIN_TEXT_PX of text, not only when a centred column already leaves a wide
 * margin. The panel takes what the full-width column does not need, between
 * SIDE_MIN_PX and SIDE_MAX_PX. Measured from the area's own box, which the
 * reserve does not change, so measuring never feeds back into itself.
 * Re-measured as the window resizes and as the shelf's push settles.
 */
export function sidePanelWidth(areaWidth: number): number | null {
  const spare = areaWidth - 2 * SIDE_GAP_PX;
  if (spare - SIDE_MIN_PX < COLUMN_MIN_TEXT_PX + COLUMN_PAD_PX) return null;
  return Math.min(SIDE_MAX_PX, Math.max(SIDE_MIN_PX, spare - COLUMN_MAX_PX));
}
