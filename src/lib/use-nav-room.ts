"use client";

import { useSyncExternalStore } from "react";

import { NAV_PRIMARY_WIDTH } from "./nav-theme";

/**
 * Whether a left-docked panel has to take the nav's labels to fit.
 *
 * The two left drawers — the agenda quick view and the AI quality review —
 * used to disagree: the review collapsed the nav to its icon rail whenever it
 * opened, the quick view never did. Toggling between them therefore moved the
 * nav as well as the drawer, so two panels of identical width opened at
 * different places and the page reflowed twice for one click.
 *
 * They now ask the same question, and it is about room rather than identity:
 * keep the nav's labels while the page can still spare them, and give them up
 * only when the window is too narrow to hold nav, panel and a usable page at
 * once. On anything from a 1366px laptop up nothing collapses at all.
 *
 * The arithmetic, for a 440px panel (NAV_PRIMARY_WIDTH is 232):
 *
 *   1280 → 1280 − 232 − 440 = 608 for the page → below the floor, collapse,
 *          which buys back the labels and leaves more room for the page
 *   1366 → 694 → fits, nav keeps its labels
 *   1440 → 768 → fits
 *
 * MIN_CONTENT_WIDTH is where an editor column stops being comfortable rather
 * than a hard limit — the page still works below it, it is just tighter than
 * a nav label is worth.
 */
export const MIN_CONTENT_WIDTH = 640;

export function navMustCollapseFor(panelWidth: number, viewportWidth: number): boolean {
  return viewportWidth - NAV_PRIMARY_WIDTH - panelWidth < MIN_CONTENT_WIDTH;
}

function subscribeToResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

/**
 * The server snapshot: a width nothing can be too narrow for, so a render
 * without a window never claims the nav must collapse.
 */
const NO_WINDOW = Number.POSITIVE_INFINITY;

/**
 * Live answer for a panel of `panelWidth`, kept current across resizes.
 *
 * Pass the width the panel actually occupies; `open` false parks the hook at
 * `false`, so a closed panel is never holding the nav collapsed.
 */
export function useNavRoom(panelWidth: number, open: boolean): boolean {
  // Subscribed rather than stored: the viewport is external state, and reading
  // it through useSyncExternalStore means no measure-then-setState pass on
  // mount — so a panel opening on a wide window cannot flash the icon rail on
  // its way to keeping the nav.
  const viewportWidth = useSyncExternalStore(
    subscribeToResize,
    () => window.innerWidth,
    () => NO_WINDOW,
  );
  return open && navMustCollapseFor(panelWidth, viewportWidth);
}
