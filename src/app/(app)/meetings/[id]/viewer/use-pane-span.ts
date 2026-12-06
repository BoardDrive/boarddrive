"use client";

import { useEffect, useState, type RefObject } from "react";

/** Insets, in px from the row's own edges, of the area two panes cover together. */
export interface PaneSpan {
  left: number;
  right: number;
}

/**
 * Where the agenda content and the docked Minutes Mode panel sit together
 * inside the viewer's row, so one control can float centred over both (the
 * Notes style's shared section pager).
 *
 * Measured rather than laid out with a wrapper: the panel is ordered beside the
 * content with CSS `order` precisely so it never moves in the DOM (moving it
 * would remount it and lose minutes being typed), and a wrapper round the two
 * would be that move. The panel is found by its landmark label; it mounts late
 * (lazy-loaded), and its arrival or a resize narrows the content, which is what
 * re-measures.
 */
export function usePaneSpan(
  rowRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  enabled: boolean,
): PaneSpan | null {
  const [span, setSpan] = useState<PaneSpan | null>(null);

  useEffect(() => {
    const row = rowRef.current;
    const content = contentRef.current;
    if (!enabled || !row || !content) {
      setSpan(null);
      return;
    }
    const measure = () => {
      const r = row.getBoundingClientRect();
      const c = content.getBoundingClientRect();
      const panel = row.querySelector<HTMLElement>('aside[aria-label="Minutes Mode"]');
      const p = panel?.getBoundingClientRect();
      const left = Math.min(c.left, p?.left ?? c.left) - r.left;
      const right = r.right - Math.max(c.right, p?.right ?? c.right);
      setSpan((prev) => (prev && prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    ro.observe(content);
    return () => ro.disconnect();
  }, [rowRef, contentRef, enabled]);

  return span;
}
