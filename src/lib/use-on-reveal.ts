"use client";

import { useEffect, useRef } from "react";

/**
 * Run `onReveal` when a page this component is on comes back into view after
 * being hidden — not on its first mount.
 *
 * With `cacheComponents` on, Next keeps recently left routes alive inside a
 * React `<Activity mode="hidden">` instead of unmounting them. Going back to
 * one reveals the same component with the same state it had when you left:
 * a loader that seeded its data once still holds the data from before you
 * went elsewhere and changed it. Effects are torn down on hide and re-run on
 * reveal, which is what this hooks into.
 *
 * In development StrictMode's mount → unmount → mount looks like a reveal, so
 * `onReveal` also runs once there. Callers must tolerate a spare call.
 */
export function useOnReveal(onReveal: () => void): void {
  const callback = useRef(onReveal);
  // Declared before the effect below so the latest closure is in place when a
  // reveal re-runs both in order.
  useEffect(() => {
    callback.current = onReveal;
  });
  const wasHidden = useRef(false);
  useEffect(() => {
    if (wasHidden.current) {
      wasHidden.current = false;
      callback.current();
    }
    return () => {
      wasHidden.current = true;
    };
  }, []);
}
