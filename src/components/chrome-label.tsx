/**
 * The visible word on a labeled chrome tile — see `CHROME_LABELED_CLASS` in
 * `src/lib/editor-chrome.ts`. Hidden below `lg`, where the tile is a square;
 * the tile's `aria-label` is what a screen reader hears at every width, so
 * this is `aria-hidden` rather than read twice.
 */
export function ChromeLabel({ children }: { children: React.ReactNode }) {
  return (
    <span aria-hidden className="hidden whitespace-nowrap text-sm font-medium lg:inline">
      {children}
    </span>
  );
}
