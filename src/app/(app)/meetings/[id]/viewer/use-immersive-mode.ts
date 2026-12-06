"use client";

import { useEffect, useLayoutEffect } from "react";

/**
 * `useLayoutEffect` warns "does nothing on the server" when it runs during
 * SSR — and this hook's callers ARE server-rendered for their first paint,
 * same as any other client component reached by a direct URL. `useEffect` is
 * a no-op difference there (nothing needs synchronous timing before *any*
 * paint has happened yet), so falling back to it for that one render sidesteps
 * the warning for free — the real fix below only matters once mounted in a
 * browser, which is exactly when `typeof window` says so.
 */
const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * Toggles `body.immersive-mode` for as long as this component is mounted —
 * hides the sidebar chrome (`aside[role="banner"]`, the mobile header) and
 * locks the page to the viewer's own fixed-position scroll surface (see the
 * rules in globals.css).
 *
 * The layout-effect timing is load-bearing, not a style preference. A passive
 * `useEffect` runs AFTER the browser paints, so on a route transition that
 * both unmounts this viewer and mounts the next page in the same React
 * commit — leaving the viewer by hitting Back is the case this is actually
 * about — the browser paints one frame of the new page's real DOM with
 * `immersive-mode` still on `body`: the sidebar still `display: none`, the
 * content column still at zero margin. Only on the NEXT frame, once the
 * passive cleanup finally runs, does the sidebar pop in. That flash reads as
 * "the old page got screenshotted for a moment" — the old page isn't there
 * anymore, the new one is just painting in the wrong layout for one frame.
 * A layout effect's cleanup runs before that first paint, so there is
 * nothing to flash.
 */
export function useImmersiveMode(): void {
  useIsomorphicLayoutEffect(() => {
    setImmersive(true);
    return () => setImmersive(false);
  }, []);
}

/**
 * Flips the class with #main-content's margin transition held off. The class
 * zeroes the margin the sidebar reserves, and that margin eases over 0.3s for
 * the person's own sidebar changes — so without the hold, leaving the viewer
 * slid the next page in from the left edge as the margin grew back to the
 * sidebar's width (and entering it slid the empty column the other way).
 */
function setImmersive(on: boolean): void {
  const main = document.getElementById("main-content");
  if (main) main.dataset.routeTransitionLock = "true";
  document.body.classList.toggle("immersive-mode", on);
  if (main) {
    // Resolve the new margin while the lock holds, so lifting it is not
    // itself a change the transition could animate.
    void getComputedStyle(main).marginLeft;
    delete main.dataset.routeTransitionLock;
  }
}
