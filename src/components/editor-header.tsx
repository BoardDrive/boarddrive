"use client";

/**
 * The one header the three editors share.
 *
 * Agenda edit, item edit and draft minutes used to draw their own top rows,
 * and had drifted into three different shapes: only the minutes editors stuck
 * to the top of the viewport; the meeting was restated three ways (a hero tile
 * with a navy date block, a two-line 16px breadcrumb, a 14px "title · date"
 * line); and the agenda editor's page actions lived in 84px squares inside its
 * hero while the other two used 48px chrome tiles. This component is the fixed
 * part of all three — back tile, page title, the page's own tiles, close — so
 * the rows can only differ where a page genuinely differs.
 *
 * ## Sticky, and where the edge lives
 *
 * The block sticks under the fixed mobile header below `md` and under any
 * in-flow banner (`--banner-offset`, e.g. /demo) above it. Its own height goes
 * out as `--editor-header-h` on the
 * content column, which is what anything docking BELOW it sticks at, and what
 * a `scroll-mt-*` has to clear so a jumped-to entity doesn't land underneath.
 *
 * The block carries no border of its own. A hairline that snaps on the instant
 * the header stuck read as the page jumping, so the rule is: the LAST pinned
 * element owns the edge, and the edge fades in across that element's travel
 * rather than appearing at a threshold. On agenda edit and draft minutes the
 * last pinned element is this header. On item edit the title field docks
 * beneath it and owns the edge instead — see `useStickyEdge` / `StickyEdge`,
 * which is the same treatment applied to a caller's own sticky element.
 */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Loader2 } from "lucide-react";

import { ArrowLeftIcon } from "@/components/ui/arrow-left-icon";
import { XIcon } from "@/components/ui/x-icon";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { cn } from "@/lib/utils";

/**
 * Shortest distance the edge is allowed to fade over, for an element that is
 * already at its sticky offset when the page is at rest — this header, whose
 * travel is zero. Without a floor its edge would be fully drawn before the
 * first pixel of scroll.
 */
const MIN_FADE_PX = 24;

/** Longest, so a page with a tall gap above the pinned element doesn't spend
 *  hundreds of pixels drawing a hairline. */
const MAX_FADE_PX = 120;

/** Hysteresis for `useHiddenBehindChrome`, so an element parked exactly on the
 *  boundary cannot flap the header's contents. */
const REVEAL_HYSTERESIS_PX = 24;

function clamp01(n: number) {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * Drive `--editor-edge` (0 → 1) on a sticky element from how close it is to
 * its resting offset.
 *
 * The element's travel — how far it rises before it sticks — is measured
 * rather than declared, because it is the gap the page's own layout leaves
 * above it, and it changes with the viewport. While the element has not yet
 * stuck, `rect.top + scrollY - stickyTop` is that distance and is invariant;
 * once it sticks, `rect.top` pins to the offset and the last reading stands.
 *
 * Writes a custom property rather than setting state: this runs on every
 * scroll frame, and a re-render per frame would cost more than the hairline
 * it is drawing.
 */
export function useStickyEdge(ref: RefObject<HTMLElement | null>, enabled = true) {
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;

    let frame = 0;
    // Seeded at the floor so the very first paint has a sane span even if the
    // element is measured while already stuck (a restored scroll position).
    let fadeSpan = MIN_FADE_PX;
    let last = -1;

    const measure = () => {
      frame = 0;
      const stickyTop = parseFloat(getComputedStyle(el).top) || 0;
      const rectTop = el.getBoundingClientRect().top;
      const y = window.scrollY;

      // Only trustworthy before it sticks — after that `rectTop` IS `stickyTop`
      // and the expression just returns the current scroll position.
      if (rectTop > stickyTop + 0.5) {
        const travel = rectTop + y - stickyTop;
        fadeSpan = Math.min(Math.max(travel, MIN_FADE_PX), MAX_FADE_PX);
      }

      const next = clamp01(y / fadeSpan);
      // Custom properties are strings, so an unchanged value still invalidates
      // style if we write it every frame.
      if (Math.abs(next - last) < 0.01 && next !== 0 && next !== 1) return;
      last = next;
      el.style.setProperty("--editor-edge", next.toFixed(3));
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref, enabled]);
}

/**
 * The hairline and its shadow, drawn at the bottom of whichever sticky element
 * is last in the pinned stack. Zero-height and absolutely positioned so it
 * cannot add to the height its own siblings are measured against, and
 * `aria-hidden` because it is decoration.
 *
 * Pair it with `useStickyEdge` on the positioned ancestor — the opacity reads
 * the custom property that hook writes, and is simply `0` until it does.
 */
export function StickyEdge() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-x-0 bottom-0 h-0 border-b border-border-light"
      style={{
        opacity: "var(--editor-edge, 0)",
        boxShadow: "0 6px 12px -8px rgba(0, 32, 69, 0.18)",
      }}
    />
  );
}

/**
 * True once `target` has scrolled up behind `chrome`.
 *
 * Agenda edit uses it to move its hero tile's controls into the header at the
 * moment the hero itself goes out of sight, so the page never has neither.
 *
 * The swap can make the header taller — on a narrow window the extra tiles
 * wrap to a second line — which does not feed back, because a sticky element
 * still occupies its place in flow: a header that grows by N pushes `target`
 * down by N as well, and both sides of the comparison move together. The
 * hysteresis below is for the ordinary case of a page parked exactly on the
 * boundary.
 */
export function useHiddenBehindChrome(
  target: RefObject<HTMLElement | null>,
  chrome: RefObject<HTMLElement | null>
) {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let frame = 0;

    const measure = () => {
      frame = 0;
      const el = target.current;
      const bar = chrome.current;
      if (!el || !bar) return;
      const edge = bar.getBoundingClientRect().bottom;
      const bottom = el.getBoundingClientRect().bottom;
      setHidden((was) =>
        was ? bottom < edge + REVEAL_HYSTERESIS_PX : bottom <= edge
      );
    };

    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [target, chrome]);

  return hidden;
}

interface EditorHeaderProps {
  /** What the page is — "Edit Agenda", "Edit Item", "Draft Minutes". */
  title: ReactNode;
  /** Where back and close both go. They are the same destination on all three
   *  editors, which is why there is one handler and not two. */
  onLeave: () => void;
  /**
   * True while `onLeave` is saving before it navigates. Optional, so callers
   * whose exit is instant leave it out. Both tiles disable (a second click
   * would start a second save) and the one that was clicked shows a spinner.
   */
  leaving?: boolean;
  backLabel: string;
  closeLabel: string;
  /** Warm the destination on hover/focus — every editor prefetches its exit. */
  onLeaveIntent?: () => void;
  /** The page's own tiles, between the title and close. */
  actions?: ReactNode;
  /**
   * Extra rows inside the sticky block, under the title row (the paper
   * editor's text toolbar). Anything docking as its OWN sticky element goes
   * outside this component instead, at `--editor-header-h`.
   */
  children?: ReactNode;
  /**
   * Set false when something else docks beneath this header and should own the
   * edge — see the note at the top of this file.
   */
  edge?: boolean;
  /**
   * The negative margin (and matching padding) that let the block's fill reach
   * the edges of the content that scrolls under it. Defaults to the column
   * padding two of the three editors use. The item editor's content bleeds out
   * to `md:-mx-5` itself, so it passes the margin alone — no padding — which
   * puts the back and close tiles flush with that content's edges.
   */
  bleedClass?: string;
  className?: string;
  /** Forwarded so a page can measure the header (agenda edit's hero swap). */
  innerRef?: RefObject<HTMLDivElement | null>;
}

export default function EditorHeader({
  title,
  onLeave,
  leaving = false,
  backLabel,
  closeLabel,
  onLeaveIntent,
  actions,
  children,
  edge = true,
  bleedClass = "-mx-4 px-4 md:-mx-6 md:px-6",
  className,
  innerRef,
}: EditorHeaderProps) {
  const ownRef = useRef<HTMLDivElement | null>(null);
  const ref = innerRef ?? ownRef;
  // Which tile started the exit, so only that one shows the spinner.
  const [clicked, setClicked] = useState<"back" | "close">("back");

  // Nothing reads the property when another element owns the edge, so don't
  // spend a scroll listener writing it.
  useStickyEdge(ref, edge);

  /**
   * Publish the header's height to the content column.
   *
   * Measured rather than written down: the title is a `clamp()`, so a narrow
   * window makes the row taller than a wide one, and an extra row inside the
   * block (the paper toolbar) changes it again. On the column rather than
   * `:root` so two editors mounted in the same tree — form and paper minutes —
   * cannot read each other's.
   */
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const column =
      el.closest<HTMLElement>("[data-content-column]") ?? el.parentElement;
    if (!column) return;
    // Floored, not offsetHeight: that rounds to the nearest pixel, so a header
    // 136.6px tall published 137px and everything stuck under it sat a
    // sub-pixel below its bottom edge — a hairline that scrolling content
    // showed through. Rounding down tucks them under the header (z-20) instead.
    const publish = () =>
      column.style.setProperty(
        "--editor-header-h",
        `${Math.floor(el.getBoundingClientRect().height)}px`
      );
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return (
    <div
      ref={ref}
      className={cn(
        // The column's own top padding lives here instead, so the gap above
        // the title scrolls UNDER the header rather than leaving a transparent
        // strip above it. The fill is what stops content showing through.
        "sticky top-[calc(3.5rem+var(--banner-offset,0px))] z-20 bg-surface pb-3 pt-6 md:top-[var(--banner-offset,0px)] md:pt-10",
        bleedClass,
        className
      )}
    >
      {/* Wraps rather than squeezing: on a phone the tiles do not fit beside
          the title, and an unwrapped row truncated the title to nothing — the
          one thing on the row that says which page you are on. Wrapped, the
          tiles drop to their own line under it. The title still truncates,
          for the window that is narrow but not narrow enough to wrap. */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 items-center gap-3">
          <button
            type="button"
            aria-label={backLabel}
            className={CHROME_BUTTON_CLASS}
            style={CHROME_BUTTON_STYLE}
            onMouseEnter={onLeaveIntent}
            onFocus={onLeaveIntent}
            disabled={leaving}
            aria-busy={leaving && clicked === "back" ? true : undefined}
            onClick={() => {
              setClicked("back");
              onLeave();
            }}
          >
            {leaving && clicked === "back" ? (
              <Loader2 className="size-5 animate-spin" aria-hidden />
            ) : (
              <ArrowLeftIcon size={20} className="absolute inset-0" />
            )}
          </button>
          <h1
            className="heading-accent min-w-0 truncate font-semibold tracking-tight"
            style={{
              fontFamily: "var(--font-display)",
              fontSize: "clamp(1.75rem, 5vw, 2.25rem)",
            }}
          >
            {title}
          </h1>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <button
            type="button"
            aria-label={closeLabel}
            className={CHROME_BUTTON_CLASS}
            style={CHROME_BUTTON_STYLE}
            onMouseEnter={onLeaveIntent}
            onFocus={onLeaveIntent}
            disabled={leaving}
            aria-busy={leaving && clicked === "close" ? true : undefined}
            onClick={() => {
              setClicked("close");
              onLeave();
            }}
          >
            {leaving && clicked === "close" ? (
              <Loader2 className="size-5 animate-spin" aria-hidden />
            ) : (
              <XIcon size={20} className="absolute inset-0" />
            )}
          </button>
        </div>
      </div>
      {children}
      {edge && <StickyEdge />}
    </div>
  );
}
