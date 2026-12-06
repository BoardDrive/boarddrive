/**
 * Scroll a settings panel to the field a search result names.
 *
 * Panels are lazy (`next/dynamic`) and several fetch their own settings before
 * rendering anything, so the target element usually does not exist at the
 * moment the result is clicked. This waits for it rather than firing once and
 * missing — the alternative is a search that silently lands you at the top of
 * the right page.
 *
 * The anchor is matched against three attributes so an entry can point at
 * whatever the panel already has: `data-setting` (stamped on every toggle row
 * by `renderToolRow`), `data-tour` (the section cards the product tour already
 * marks), or a plain element id.
 */
const WAIT_MS = 4000;
const HIGHLIGHT_MS = 1600;

function findAnchor(root: ParentNode, anchor: string): HTMLElement | null {
  const escaped = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(anchor) : anchor;
  return root.querySelector<HTMLElement>(
    `[data-setting="${escaped}"], [data-tour="${escaped}"], #${escaped}`
  );
}

/**
 * Wait for `anchor` inside `root`, then scroll it into view and flash it.
 * Returns a cleanup function; call it if the panel changes again first.
 */
export function revealSetting(root: HTMLElement, anchor: string): () => void {
  let cancelled = false;
  let observer: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let highlightTimer: ReturnType<typeof setTimeout> | null = null;
  let highlighted: HTMLElement | null = null;

  const stop = () => {
    observer?.disconnect();
    observer = null;
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const attempt = () => {
    if (cancelled) return false;
    const el = findAnchor(root, anchor);
    if (!el) return false;
    stop();
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("setting-flash");
    highlighted = el;
    highlightTimer = setTimeout(() => {
      el.classList.remove("setting-flash");
      highlighted = null;
    }, HIGHLIGHT_MS);
    return true;
  };

  if (!attempt()) {
    observer = new MutationObserver(() => {
      attempt();
    });
    observer.observe(root, { childList: true, subtree: true });
    timer = setTimeout(stop, WAIT_MS);
  }

  return () => {
    cancelled = true;
    stop();
    if (highlightTimer) clearTimeout(highlightTimer);
    highlighted?.classList.remove("setting-flash");
  };
}
