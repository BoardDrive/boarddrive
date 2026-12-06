"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  CONTENT_REVEAL_READY_EVENT,
  normalizePathForCompare,
  progressShouldAwait,
  progressWaitsForContent,
} from "@/lib/route-skeleton";
import { subscribeProgressStart } from "@/lib/progress-bar";
import { markAppShellMounted } from "@/lib/app-shell-mounted";
import { BOOT_PARAM } from "@/lib/root-redirect";

/** Default safety when finishing on pathname change. */
const SAFETY_MS = 3000;

/**
 * The query string as navigation sees it: without the service worker's
 * pass-through marker, which BootParamCleanup strips from the address bar
 * right after a cold load. Counted, that strip read as a navigation and
 * restarted the bar after the page had already loaded.
 */
function searchKey(searchParams: { toString(): string }): string {
  const sp = new URLSearchParams(searchParams.toString());
  sp.delete(BOOT_PARAM);
  return sp.toString();
}
/** Longer cap while waiting for ContentReveal on former skeleton routes. */
const CONTENT_WAIT_SAFETY_MS = 8000;

export default function NavigationProgress() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [isPending] = useTransition();
  const [progress, setProgress] = useState(0);
  const [visible, setVisible] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const safetyRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const prevKey = useRef(`${pathname}?${searchKey(searchParams)}`);
  const prevPathname = useRef(pathname);
  /** Destination path that still needs ContentReveal before we finish. */
  const awaitingContentRef = useRef<string | null>(null);
  /** The page on screen that has already reported ContentReveal ready. */
  const readyPathRef = useRef<string | null>(null);
  const visibleRef = useRef(false);
  // Mirrored into a ref so the navigation effects below can read the CURRENT
  // value without taking `visible` as a dependency, which would re-run them on
  // every show/hide. Synced in an effect rather than during render: the readers
  // are all effects and timers that run after commit, and writing a ref while
  // rendering is what React tells you not to do.
  useEffect(() => {
    visibleRef.current = visible;
  });

  // Mounted by AppShell on every page, so its first effect marks the end of
  // the document's first commit (see DelayedLoader).
  useEffect(() => {
    markAppShellMounted();
  }, []);

  const clear = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    if (intervalRef.current) clearInterval(intervalRef.current);
    if (safetyRef.current) clearTimeout(safetyRef.current);
  }, []);

  const finish = useCallback(() => {
    clear();
    awaitingContentRef.current = null;
    setProgress(100);
    timerRef.current = setTimeout(() => {
      setVisible(false);
      setProgress(0);
    }, 300);
  }, [clear]);

  const start = useCallback(
    (opts?: { awaitContentFor?: string }) => {
      // Started after the page it waits for is already on screen and has
      // said so (see progressShouldAwait): there is nothing left to show.
      if (
        opts?.awaitContentFor &&
        !progressShouldAwait(opts.awaitContentFor, readyPathRef.current, window.location.pathname)
      ) {
        return;
      }
      clear();
      setProgress(0);
      setVisible(true);
      const awaitPath = opts?.awaitContentFor
        ? normalizePathForCompare(opts.awaitContentFor)
        : null;
      awaitingContentRef.current = awaitPath;
      let current = 0;
      intervalRef.current = setInterval(() => {
        // Ease toward 85% but never reach it
        const step = (85 - current) * 0.08;
        current = Math.min(current + step, 84);
        setProgress(current);
      }, 50);
      const safetyMs = awaitPath ? CONTENT_WAIT_SAFETY_MS : SAFETY_MS;
      safetyRef.current = setTimeout(finish, safetyMs);
    },
    [clear, finish]
  );

  // Show progress immediately when React transition starts (useTransition pending state)
  useEffect(() => {
    if (isPending && !visible) {
      start(
        progressWaitsForContent(pathname)
          ? { awaitContentFor: pathname }
          : undefined
      );
    }
  }, [isPending, visible, start, pathname]);

  // Programmatic starts (dashboard tiles → edit, etc.)
  useEffect(
    () =>
      subscribeProgressStart((opts) => {
        start(
          opts?.awaitContentFor
            ? { awaitContentFor: opts.awaitContentFor }
            : undefined
        );
      }),
    [start]
  );

  // Detect navigation start via clicks on same-origin anchor tags
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement).closest("a");
      if (!target) return;
      const href = target.getAttribute("href");
      if (!href) return;
      if (href.startsWith("/") && !href.startsWith("//") && !target.target) {
        // A #fragment never leaves the page, so it is not part of the compare:
        // `/meetings/1#item-5` clicked on /meetings/1 must not start a bar that
        // nothing will finish.
        const [hrefPath, hrefSearch = ""] = href.split("#")[0].split("?");
        const currentSearch = searchKey(searchParams);
        if (hrefPath !== pathname || searchKey(new URLSearchParams(hrefSearch)) !== currentSearch) {
          // Only a new page mounts new content to wait for. A query-string
          // change on the same page (a dashboard deep link) re-renders in
          // place and never signals ready again, so waiting would hold the
          // bar until its safety timeout.
          start(
            hrefPath !== pathname && progressWaitsForContent(hrefPath)
              ? { awaitContentFor: hrefPath }
              : undefined
          );
        }
      }
    };
    document.addEventListener("click", handleClick);
    return () => document.removeEventListener("click", handleClick);
  }, [pathname, searchParams, start]);

  // Path or search changed — finish immediately unless this destination waits
  // for ContentReveal.
  useEffect(() => {
    const key = `${pathname}?${searchKey(searchParams)}`;
    if (key === prevKey.current) return;
    prevKey.current = key;
    const samePage = pathname === prevPathname.current;
    prevPathname.current = pathname;
    // A ready signal belongs to the page that sent it.
    if (readyPathRef.current !== normalizePathForCompare(pathname)) readyPathRef.current = null;

    // Same page, new query string: the content is already there (see the
    // click handler). Finish rather than wait for a signal that won't come.
    if (!samePage && progressWaitsForContent(pathname)) {
      // Keep the bar running until content-reveal-ready. Re-arm the safety
      // timer against this destination if we were already awaiting something.
      awaitingContentRef.current = normalizePathForCompare(pathname);
      if (visibleRef.current) {
        if (safetyRef.current) clearTimeout(safetyRef.current);
        safetyRef.current = setTimeout(finish, CONTENT_WAIT_SAFETY_MS);
      } else {
        start({ awaitContentFor: pathname });
      }
      return;
    }

    finish();
  }, [pathname, searchParams, finish, clear, start]);

  // Former skeleton routes: finish when real content mounts.
  useEffect(() => {
    const handleReady = (e: Event) => {
      const detail = (e as CustomEvent<{ pathname: string }>).detail;
      if (detail?.pathname) readyPathRef.current = normalizePathForCompare(detail.pathname);
      if (!detail?.pathname || !awaitingContentRef.current) return;
      if (normalizePathForCompare(detail.pathname) !== awaitingContentRef.current) {
        return;
      }
      finish();
    };
    window.addEventListener(CONTENT_REVEAL_READY_EVENT, handleReady);
    return () => window.removeEventListener(CONTENT_REVEAL_READY_EVENT, handleReady);
  }, [finish]);

  useEffect(() => () => clear(), [clear]);

  if (!visible) return null;

  return (
    <div
      style={{
        position: "fixed",
        top: 0,
        left: 0,
        right: 0,
        height: "10px",
        zIndex: 9999,
        pointerEvents: "none",
      }}
    >
      <div
        style={{
          height: "100%",
          width: `${progress}%`,
          background: "var(--primary-400, #7b9fd4)",
          transition: progress === 100 ? "width 0.15s ease-out" : "width 0.05s linear",
          boxShadow: "0 0 12px var(--primary-400, #7b9fd4)",
        }}
      />
    </div>
  );
}
