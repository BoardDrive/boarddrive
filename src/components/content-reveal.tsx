"use client";

import { useLayoutEffect } from "react";
import { usePathname } from "next/navigation";
import {
  dispatchContentRevealReady,
  dispatchRouteRevealComplete,
  isRouteOverlayActive,
  isRouteAwaitingReveal,
} from "@/lib/route-skeleton";

/**
 * Marks the real page body so the route-transition machinery knows when it has
 * arrived.
 *
 * On mount it dispatches content-reveal-ready: during the overlay's grace
 * period this cancels the pending skeleton (a warm navigation swaps directly,
 * with no loading UI and no animation). If the skeleton overlay is already
 * covering the page — a cold load that outran the grace period — the content
 * mounts and lays out beneath the opaque overlay (kept visibility-hidden by
 * the route flags), and one frame later this dispatches reveal-complete:
 * RouteTransitionOverlay then clears those flags and crossfades itself out
 * over the finished page in the same frame the content first paints.
 *
 * This used to run a 300ms invisible opacity fade on the content and signal
 * completion afterwards, which held the skeleton on screen for 300ms after the
 * page was ready. The visible crossfade now lives in the overlay (150ms, cold
 * loads only), so warm navigations carry no animation at all.
 */
export function ContentReveal({
  children,
  className,
  ...rest
}: {
  children: React.ReactNode;
  className?: string;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "children" | "className">) {
  const pathname = usePathname();

  useLayoutEffect(() => {
    dispatchContentRevealReady(pathname);
    if (!(isRouteOverlayActive() || isRouteAwaitingReveal())) {
      // No overlay covering us (warm nav or cold SSR load) — nothing to lift.
      return;
    }
    // Let the browser paint this content under the opaque overlay, then hand
    // off. rAF (not transitionend/timeout): it cannot be missed and adds no
    // artificial delay.
    const raf = requestAnimationFrame(() => dispatchRouteRevealComplete());
    return () => cancelAnimationFrame(raf);
  }, [pathname]);

  return (
    <div
      className={className ? `content-reveal ${className}` : "content-reveal"}
      {...rest}
    >
      {children}
    </div>
  );
}
