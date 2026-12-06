"use client";

/**
 * A loader that waits before it appears.
 *
 * The editors (agenda, item, minutes) draw nothing while their data loads and
 * let the top progress bar cover the wait. That is right for a fast load — a
 * loader that flashes for 150ms reads worse than none — but a slow one left a
 * blank page under a thin bar. This shows the page's loader only once the
 * wait has outlasted `delayMs`, faded in so it arrives rather than pops.
 *
 * Except on a cold page load. There the root layout's boot loader
 * (app-boot-loader.tsx) is already on screen, and waiting would draw
 * logo → blank → logo. So the render that belongs to the document's first
 * commit shows the boot loader again at once, unfaded and fixed to the
 * viewport, so it is the same picture in the same place: the sidebar appears
 * around it rather than the mark jumping into the content column.
 *
 * "Cold" has two signs, and both are needed:
 *
 *   - `appShellMounted()` is false: the app shell has not committed yet, so
 *     this render is part of the document's first one.
 *   - React is hydrating this component. The page streams in after the shell
 *     on a cold load, so by the time it hydrates the shell may already have
 *     mounted — but what the server sent is the loader, and the first client
 *     render must match it. Reading only the flag here rendered null over the
 *     server's logo: a hydration error (React #418), and the logo vanished for
 *     the full delay before coming back.
 */
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { appShellMounted } from "@/lib/app-shell-mounted";
import { AppBootLoader } from "@/components/app-boot-loader";

const noSubscribe = () => () => {};

/** True while React hydrates server HTML (and on the server), false after. */
function useHydrating(): boolean {
  return useSyncExternalStore(
    noSubscribe,
    () => false,
    () => true
  );
}

export function DelayedLoader({
  children,
  delayMs = 400,
  coldBoot = false,
}: {
  children: ReactNode;
  delayMs?: number;
  /**
   * Whether a cold load shows the boot loader (in its own place) instead of
   * `children`. For a page-sized loader that takes over from the boot screen;
   * leave it off for a small inline one, which the boot screen never shows.
   */
  coldBoot?: boolean;
}) {
  const hydrating = useHydrating();
  // Latched on the first render: whatever that render was, it stays.
  const [immediate] = useState(() => hydrating || !appShellMounted());
  const [show, setShow] = useState(immediate);

  useEffect(() => {
    if (show) return;
    const timer = window.setTimeout(() => setShow(true), delayMs);
    return () => window.clearTimeout(timer);
  }, [show, delayMs]);

  if (!show) return null;
  if (immediate) return coldBoot ? <AppBootLoader fill="viewport" /> : <>{children}</>;
  return <div className="animate-in fade-in duration-200">{children}</div>;
}
