/**
 * The typeface of the immersive agenda reading column — a per-district choice
 * a SUPERUSER makes under Settings → Branding.
 *
 * Three serif and three sans. The three that are bundled (Newsreader, Inter,
 * Manrope — see src/app/fonts.ts) resolve through the CSS variables next/font
 * declares; the other three are system stacks, which cost no download but look
 * a little different per OS (that is stated on the picker, not hidden).
 *
 * Only the reading column follows this. The sidebar, pager and every other
 * screen keep Inter/Manrope.
 *
 * Each face also carries a `scale` so a district that switches fonts keeps the
 * same reading size. Faces with a short lowercase (Newsreader most of all) look
 * a size smaller than Inter at one font-size; the reading column multiplies
 * every READING_TYPE size by this. It is the square root of Inter's x-height
 * over the face's — half way, in ratio terms, between no correction and fully
 * matching lowercase height, which over-enlarges a serif whose capitals are
 * already close to Inter's. x-heights (per em): Inter 0.546, Manrope 0.540,
 * Newsreader 0.426 (measured from src/app/fonts), Georgia 0.481, Palatino
 * Linotype 0.469; System assumes Segoe UI/SF/Roboto at about 0.51.
 *
 * One more entry is a style, not just a face: **Notes** (`kind: "style"`)
 * sets the column in Nunito Sans (bundled) AND switches the viewer to a
 * plainer layout modelled on the Bear notes app — a narrower measure, no rules
 * between items, sentence-case labels, a pale blue highlighter on the
 * recommended action, and attachments as described tiles grouped under the
 * public description or the private note they belong to. See
 * {@link usesNotesLayout}; every other entry keeps the standard layout.
 *
 * This module is client-safe.
 */

/** Tenant setting key. Unset or an unknown value means {@link DEFAULT_VIEWER_FONT}. */
export const VIEWER_FONT_SETTING_KEY = "agendaViewerFont";

export const VIEWER_FONTS = [
  { id: "georgia", label: "Georgia", kind: "serif", scale: 1.06, stack: 'Georgia, "Times New Roman", serif' },
  { id: "newsreader", label: "Newsreader", kind: "serif", scale: 1.13, stack: 'var(--font-newsreader), Georgia, serif' },
  { id: "palatino", label: "Palatino", kind: "serif", scale: 1.08, stack: '"Palatino Linotype", Palatino, "Book Antiqua", Georgia, serif' },
  { id: "inter", label: "Inter", kind: "sans", scale: 1, stack: 'var(--font-inter), system-ui, sans-serif' },
  { id: "manrope", label: "Manrope", kind: "sans", scale: 1, stack: 'var(--font-manrope), system-ui, sans-serif' },
  { id: "system", label: "System", kind: "sans", scale: 1.03, stack: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif' },
  // Nunito Sans x-height ~0.49 per em, so the same square-root correction.
  { id: "notes", label: "Notes", kind: "style", scale: 1.05, stack: 'var(--font-nunito-sans), "Avenir Next", Avenir, system-ui, sans-serif' },
] as const;

export type ViewerFontId = (typeof VIEWER_FONTS)[number]["id"];

/** The app's own body face — what the viewer used before the two-day
 *  Newsreader trial that preceded this setting. */
export const DEFAULT_VIEWER_FONT: ViewerFontId = "inter";

export function isViewerFontId(value: unknown): value is ViewerFontId {
  return VIEWER_FONTS.some((f) => f.id === value);
}

/** A stored value → a font id; anything unrecognised falls back to the default. */
export function resolveViewerFont(value: string | null | undefined): ViewerFontId {
  return isViewerFontId(value) ? value : DEFAULT_VIEWER_FONT;
}

/** An id's entry; the default's for an id that is not in the list. */
function viewerFont(id: ViewerFontId) {
  return VIEWER_FONTS.find((f) => f.id === id) ?? VIEWER_FONTS.find((f) => f.id === DEFAULT_VIEWER_FONT)!;
}

export function viewerFontStack(id: ViewerFontId): string {
  return viewerFont(id).stack;
}

/** Multiplier on the reading sizes that keeps this face at Inter's visual size. */
export function viewerFontScale(id: ViewerFontId): number {
  return viewerFont(id).scale;
}

/** Whether this choice also switches the viewer to the Notes layout. */
export function usesNotesLayout(id: ViewerFontId): boolean {
  return viewerFont(id).kind === "style";
}
