/**
 * The chrome tile — the 48px rounded square that every editor's top row is
 * built from (back, close, print, save, owner, the meeting date block).
 *
 * It lives in `src/lib/` rather than beside any one editor because all three
 * editors' headers are the same component now (`EditorHeader`), and the date
 * tile that sits in that row is a plain div rather than a button. Both need
 * the same box, and neither should be the one that owns it.
 *
 * Previously this pair lived in `minutes-review/minutes-editor-chrome.ts` and
 * was hand-copied into the agenda and item editors, which is how those three
 * rows drifted apart in the first place.
 */

/** The 48px square every top-row control is drawn in. */
export const CHROME_BUTTON_CLASS =
  "relative inline-flex size-12 shrink-0 items-center justify-center rounded-lg p-0 transition-colors";

/**
 * Its fill. A tint of the page rather than a named token: the row sits on
 * `--surface` on every page, and a fixed grey would stop tracking a district's
 * branding if the surface ever moves.
 */
export const CHROME_BUTTON_STYLE = {
  background: "rgba(0,0,0,0.06)",
  color: "var(--text)",
} as const;

/**
 * Add to a chrome tile that carries a visible word beside its icon
 * (`ChromeLabel`). Below `lg` the tile stays the 48px square — a phone's row
 * already holds the date tile, owner, actions, back and close — and from `lg`
 * it widens to fit the word. Icons drawn `absolute inset-0` inside the tile
 * also take `ICON_IN_LABELED_TILE`, so they sit beside the word rather than
 * under it.
 *
 * Back and close stay icon-only: every page has them in the same place.
 */
export const CHROME_LABELED_CLASS = "lg:w-auto lg:gap-2 lg:px-3.5";

/** For an icon that fills the tile (`absolute inset-0`) on a labeled tile. */
export const ICON_IN_LABELED_TILE = "absolute inset-0 lg:static";
