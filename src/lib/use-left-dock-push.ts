"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * `md:p-4` on every left-dock sheet shell. The panel box starts this far past
 * `--panel-dock-left`. Shared with `leftDockContentWidth` so a tabbed drawer
 * and a plain sheet agree on the inset.
 */
export const LEFT_DOCK_SHELL_PAD = 16;

/**
 * Width to register for a left sheet with no edge tabs (Help, Do It For Me).
 * The sheet starts one shell pad past `--panel-dock-left`, so claiming only
 * its own width leaves that strip of the page under the card.
 */
export function leftDockSheetClearance(panelWidth: number): number {
  return panelWidth + LEFT_DOCK_SHELL_PAD;
}

/**
 * Whether a left drawer has to push page content aside, or can sit in the
 * empty margin beside a centred column.
 *
 * On a wide window the column starts well right of the drawer, and pushing
 * would move something that was never going to be covered. On a laptop the
 * drawer overlaps the column, and then the page has to give up the room —
 * the drawer's full width, because the column re-centres in whatever is left.
 *
 * The column's geometry is captured while the drawer is closed (or on the
 * first pass before this panel has registered with the dock). Measuring while
 * open is unsafe: releasing a push updates React before it updates
 * `--sidebar-width`, so a resize in that window measures a column we have
 * already moved, concludes it is still overlapping, and pushes straight back.
 *
 * Pages opt in by marking their centred column with `data-content-column`.
 * With no such mark the hook cannot prove there is room. It leaves the page
 * unpushed — and retries on resize — unless `pushWithoutColumn` is set.
 * Help and Do It For Me open on every page, so they set it: a sheet that
 * cannot find a column still has to clear whatever is actually there.
 */
export function useLeftDockPush(
  panelWidth: number,
  open: boolean,
  options?: { pushWithoutColumn?: boolean },
): boolean {
  const pushWithoutColumn = options?.pushWithoutColumn ?? false;
  const [needsPush, setNeedsPush] = useState(false);
  const naturalRef = useRef<{ navBase: number; columnWidth: number } | null>(null);
  const wasOpenRef = useRef(open);

  const evaluate = useCallback(() => {
    const nat = naturalRef.current;
    if (!nat) {
      if (pushWithoutColumn) setNeedsPush(true);
      return;
    }
    const margin = Math.max(
      0,
      (window.innerWidth - nat.navBase - nat.columnWidth) / 2,
    );
    setNeedsPush(margin < panelWidth);
  }, [panelWidth, pushWithoutColumn]);

  useEffect(() => {
    const sync = () => {
      // The moment the panel opens, nothing has pushed yet, so the page is
      // still in its natural position — a fresh read. The capture from when it
      // was closed can be stale (taken before the side rail joined the nav, or
      // while the column was still laying out), and a stale read that says
      // "there is room" leaves the sheet sitting on the content. Keep the
      // LARGER of the two reads per value: over-estimating only pushes the
      // page a little, under-estimating covers it.
      const justOpened = open && !wasOpenRef.current;
      wasOpenRef.current = open;
      if (!open || naturalRef.current === null || justOpened) {
        const column = document.querySelector("[data-content-column]");
        const navBase = parseFloat(
          getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width"),
        );
        if (column && !Number.isNaN(navBase)) {
          const fresh = { navBase, columnWidth: column.getBoundingClientRect().width };
          const prev = naturalRef.current;
          naturalRef.current =
            justOpened && prev
              ? {
                  navBase: Math.max(prev.navBase, fresh.navBase),
                  columnWidth: Math.max(prev.columnWidth, fresh.columnWidth),
                }
              : fresh;
        }
      }
      evaluate();
    };
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, [open, evaluate]);

  return open && needsPush;
}
