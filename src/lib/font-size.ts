/**
 * Reader font-size preference.
 *
 * Extracted so every surface that offers the control shares one storage key and
 * one clamp. A second copy of these constants would drift, and the surfaces
 * would then disagree about a preference the reader set once — the scale is
 * applied to <html>, so they are genuinely the same setting.
 *
 * Browser-only: every function here touches `localStorage` or `document`.
 */

export const FONT_SIZE_KEY = "boardagenda-font-size";
export const DEFAULT_FONT_PX = 16;
/** Scale of 1 = DEFAULT_FONT_PX; the scrubber's reset target. */
export const DEFAULT_FONT_SCALE = 1;
export const MIN_FONT_SCALE = 0.8;
export const MAX_FONT_SCALE = 1.5;
export const FONT_SCALE_STEP = 0.1;

export function clampFontScale(scale: number): number {
  return Math.max(MIN_FONT_SCALE, Math.min(MAX_FONT_SCALE, Math.round(scale * 10) / 10));
}

/**
 * The saved scale, or `null` when nothing valid is stored.
 *
 * Null rather than a default of 1 on purpose: a caller restoring on mount must
 * be able to tell "no preference" from "preference of 1x", so it can leave the
 * document's font size untouched instead of pinning it to 16px.
 */
export function readFontScale(): number | null {
  const saved = localStorage.getItem(FONT_SIZE_KEY);
  if (!saved) return null;
  const px = parseInt(saved, 10);
  if (!Number.isFinite(px)) return null;
  const scale = px / DEFAULT_FONT_PX;
  return scale >= MIN_FONT_SCALE && scale <= MAX_FONT_SCALE ? scale : null;
}

/**
 * CSS custom property mirroring the active reader scale (actual applied
 * root px / 16). Chrome that must stay fixed can read this; prefer sizing
 * that chrome in px — zoom counters drift a pixel or two from rounding.
 */
export const READER_FONT_SCALE_VAR = "--reader-font-scale";

/** Set the scale on <html> without persisting it — for restoring on mount. */
export function setDocumentFontScale(scale: number): void {
  const root = document.documentElement;
  // Round once, then publish that same ratio as --reader-font-scale.
  // Footer chrome counters with zoom: 1/var; if the var stayed fractional
  // (e.g. 1.1) while font-size snapped to 18px (1.125×), Sign In still
  // nudged a few pixels on each scrubber step.
  const px = Math.round(scale * DEFAULT_FONT_PX);
  root.style.fontSize = `${px}px`;
  root.style.setProperty(READER_FONT_SCALE_VAR, String(px / DEFAULT_FONT_PX));
}

/** Apply and persist. Returns the clamped scale actually applied. */
export function applyFontScale(scale: number): number {
  const clamped = clampFontScale(scale);
  setDocumentFontScale(clamped);
  localStorage.setItem(FONT_SIZE_KEY, String(Math.round(clamped * DEFAULT_FONT_PX)));
  invalidateAndNotify();
  return clamped;
}

/* ── useSyncExternalStore adapter ──────────────────────────────────────────
 *
 * localStorage is an external store, so a component that reads it should
 * subscribe rather than copy the value into state on mount — which is both
 * what `react-hooks/set-state-in-effect` is warning about and, incidentally,
 * what makes two surfaces showing this control agree with each other.
 *
 * Additive: `FontSizeControl` still uses its own `useState` and is unaffected.
 */

let cachedScale: number | null = null;
const listeners = new Set<() => void>();

function invalidateAndNotify(): void {
  cachedScale = null;
  for (const listener of listeners) listener();
}

export function subscribeFontScale(onChange: () => void): () => void {
  listeners.add(onChange);
  // The `storage` event fires only in OTHER tabs, which is why applyFontScale
  // notifies directly as well — between them, every writer reaches every
  // reader. A null `key` means the whole store was cleared.
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === FONT_SIZE_KEY) invalidateAndNotify();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

/** Cached because React may call this many times per render. */
export function getFontScaleSnapshot(): number {
  if (cachedScale === null) cachedScale = readFontScale() ?? 1;
  return cachedScale;
}

/** No localStorage during SSR — render unscaled, then correct on hydration. */
export function getFontScaleServerSnapshot(): number {
  return 1;
}
