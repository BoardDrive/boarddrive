"use client";

import { ArrowBigLeftDash, ArrowBigRightDash, ArrowBigUpDash } from "lucide-react";
import type { PagerSection } from "@/lib/section-neighbors";

interface SectionPagerProps {
  /**
   * Omit entirely to leave the Last-section button out (the Minutes Mode
   * panel's narrow column doesn't offer it); pass `null` once a `prev` value
   * exists but there is no previous section, to render it disabled.
   */
  prev?: PagerSection | null;
  next: PagerSection | null;
  onNavigate: (sectionId: string, direction: "prev" | "next") => void;
  /** Scrolls the reading pane back to the section title. */
  onBackToTop: () => void;
  /** Single-column layout for the Minutes Mode panel's narrow column. */
  compact?: boolean;
  /**
   * Layout rhythm (TYPE_SCALE). Rem still follows A± via `<html>`; compact
   * Minutes Mode ignores this.
   */
  t?: number;
  /** Where the row sits in its column. The reading pane left-aligns it under
   *  its left-aligned content; the Minutes Mode column keeps it centred. */
  align?: "center" | "start" | "end";
}

/** Near-black fill shared with the sidebar's selected view-toggle pill
 *  (agenda-sidebar.tsx) — the one other solid black control in this viewer. */
const PILL_BG = "#17171a";

/**
 * Three destinations at the end of a section: Last jumps to the previous
 * section, Top scrolls back within this one, Next carries the reader on. They
 * are one size — equal-width columns of one height — but not one weight: Next is
 * the solid black pill, the thing most readers press, while Last and Top are
 * outlined, so the row has a single focal point.
 */
export default function SectionPager({
  prev,
  next,
  onNavigate,
  onBackToTop,
  compact = false,
  t = 1,
  align = "center",
}: SectionPagerProps) {
  const scale = compact ? 1 : t;
  const iconSize = `${0.75 * scale}rem`;
  // The same box for all three (a border on each, transparent on Next, so the
  // outlined ones are not 2px bigger).
  const base = {
    borderRadius: "0.625rem",
    paddingTop: `${0.5 * scale}rem`,
    paddingBottom: `${0.5 * scale}rem`,
    // Side padding rides a variable so the narrowest tier below can tighten it
    // (an inline value would beat any class).
    ["--pager-px" as string]: `${0.75 * scale}rem`,
    fontSize: `${0.75 * scale}rem`,
    fontWeight: 600,
    border: "1px solid transparent",
  };
  const primaryStyle = { ...base, background: PILL_BG, color: "#fff" };
  const quietStyle = {
    ...base,
    // Solid, not transparent: the row can float over text scrolling beneath it.
    background: "var(--card)",
    color: "var(--text)",
    borderColor: "var(--border)",
  };
  const count = (prev !== undefined ? 1 : 0) + 2;
  // " section" is the part that goes when the row is squeezed (large text on a
  // narrow column): a container query on the row, whose rem is the live
  // A±-scaled root size, so the threshold moves with the text. The Minutes
  // column is always that narrow and keeps the full label.
  const sectionWord = compact ? "inline" : "hidden @[33rem]:inline";
  // Squeezed further (very large text, narrow column): the icons go too, and the
  // side padding tightens, so the bare word still fits its button.
  const iconTier = compact ? "" : "hidden @[24rem]:block";
  const padTier = compact ? "px-(--pager-px)" : "px-1 @[24rem]:px-(--pager-px)";
  // Equal columns. In the reading pane each is as wide as the longest label
  // ("NEXT section") needs — but only AT MOST that: the width is in rem, so it
  // grows with the A± text size, and a fixed track overflowed the column and, with
  // the row right-aligned, ran off its LEFT edge under the sidebar. `minmax(0, …)`
  // lets the three shrink together to whatever the column has. In the narrow
  // Minutes column they simply share the row.
  const column = compact ? "minmax(0, 1fr)" : `minmax(0, ${8.75 * scale}rem)`;

  return (
    <nav
      aria-label="Section navigation"
      className="@container grid items-center"
      style={{
        gridTemplateColumns: `repeat(${count}, ${column})`,
        justifyContent: align === "center" ? "center" : align,
        gap: `${0.5 * scale}rem`,
      }}
      data-testid="section-pager"
    >
      {prev !== undefined && (
        <button
          type="button"
          disabled={!prev}
          onClick={() => prev && onNavigate(prev.id, "prev")}
          // Spelled out because in its disabled state the button has no useful
          // visible name beyond the generic label.
          aria-label={prev ? `Previous section: ${prev.title}` : "No previous section"}
          className={`inline-flex min-w-0 items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap ${padTier} transition-colors hover:bg-black/5 disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent`}
          style={quietStyle}
        >
          <ArrowBigLeftDash
            className={`shrink-0 ${iconTier}`}
            style={{ width: iconSize, height: iconSize }}
            strokeWidth={2}
          />
          <span>
            LAST<span className={sectionWord}> section</span>
          </span>
        </button>
      )}

      <button
        type="button"
        onClick={onBackToTop}
        className={`inline-flex min-w-0 items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap ${padTier} transition-colors hover:bg-black/5`}
        style={quietStyle}
      >
        <ArrowBigUpDash className={`shrink-0 ${iconTier}`} style={{ width: iconSize, height: iconSize }} strokeWidth={2} />
        TOP
      </button>

      <button
        type="button"
        disabled={!next}
        onClick={() => next && onNavigate(next.id, "next")}
        // Spelled out because in its disabled state the button has no useful
        // visible name beyond the generic label.
        aria-label={next ? `Next section: ${next.title}` : "No next section"}
        className={`inline-flex min-w-0 items-center justify-center gap-1.5 overflow-hidden whitespace-nowrap ${padTier} transition-opacity hover:opacity-85 disabled:opacity-40 disabled:cursor-default`}
        style={primaryStyle}
      >
        <ArrowBigRightDash
          className={`shrink-0 ${iconTier}`}
          style={{ width: iconSize, height: iconSize }}
          strokeWidth={2}
        />
        <span>
          NEXT<span className={sectionWord}> section</span>
        </span>
      </button>
    </nav>
  );
}
