"use client";

import { ArrowUp, ChevronLeft, ChevronRight } from "lucide-react";
import type { PagerSection } from "@/lib/section-neighbors";
import { NOTES_COLUMN_MARGIN_LEFT, NOTES_MEASURE } from "./shared";

/**
 * The Notes layout's section navigation (see notes-section.tsx): one light
 * capsule, as wide as the reading column, floating at the bottom of the pane.
 * Previous names the section it goes to on the left, Top sits in the middle,
 * Next names its section on the right. Each half is its own target, so the
 * whole left or right of the bar works. Long titles truncate.
 *
 * A missing neighbour leaves its half empty rather than collapsing it, so Top
 * stays in the middle on the first and last sections.
 *
 * Desktop only; phones keep the viewer's fixed bottom bar.
 */
export default function NotesPager({
  prev,
  next,
  onNavigate,
  onBackToTop,
  maxWidth = NOTES_MEASURE,
  align = "column",
}: {
  prev: PagerSection | null;
  next: PagerSection | null;
  onNavigate: (sectionId: string, direction: "prev" | "next") => void;
  onBackToTop: () => void;
  /** The reading column's measure by default; the shared Minutes Mode pager sets its own. */
  maxWidth?: string;
  /**
   * `column` (default): lined up with the reading column above it, which is
   * centred only up to a capped gap from the sidebar (NOTES_COLUMN_MARGIN_LEFT).
   * `center`: centred in its box — the shared pager over both Minutes Mode panes.
   */
  align?: "column" | "center";
}) {
  const half = "min-w-0 flex items-center gap-2.5 rounded-xl transition-colors hover:bg-black/[0.04]";
  const halfStyle = { minHeight: "3.25rem" };
  const divider = (
    <span aria-hidden className="shrink-0" style={{ width: "1px", margin: "0.625rem 0.125rem", background: "var(--border-light)" }} />
  );
  const label = { fontSize: "0.78125rem", color: "var(--text-light)", lineHeight: 1.3 };
  const title = { fontSize: "0.9375rem", fontWeight: 700, color: "var(--text)", lineHeight: 1.3 };
  const chevron = { width: "1.25rem", height: "1.25rem", color: "var(--text-muted)" };

  return (
    <nav
      aria-label="Section navigation"
      data-testid="section-pager"
      className="grid items-stretch"
      style={{
        // Equal outer tracks keep Top centred whichever halves are present (a
        // flex basis of 0 still adds each button's padding, which skewed it).
        gridTemplateColumns: "minmax(0, 1fr) auto auto auto minmax(0, 1fr)",
        maxWidth,
        marginLeft: align === "column" ? NOTES_COLUMN_MARGIN_LEFT : "auto",
        marginRight: "auto",
        padding: "0.25rem",
        background: "var(--card)",
        border: "1px solid var(--border-light)",
        borderRadius: "1rem",
        boxShadow: "0 4px 16px rgba(0,32,69,0.10), 0 1px 3px rgba(0,32,69,0.06)",
      }}
    >
      {prev ? (
        <button
          type="button"
          onClick={() => onNavigate(prev.id, "prev")}
          aria-label={`Previous section: ${prev.title}`}
          className={`${half} text-left`}
          style={{ ...halfStyle, padding: "0 1rem 0 0.625rem" }}
        >
          <ChevronLeft aria-hidden className="shrink-0" style={chevron} strokeWidth={1.8} />
          <span className="min-w-0 flex flex-col">
            <span style={label}>Previous</span>
            <span className="truncate" style={title}>{prev.title}</span>
          </span>
        </button>
      ) : (
        <span />
      )}
      {divider}
      <button
        type="button"
        onClick={onBackToTop}
        className="shrink-0 flex flex-col items-center justify-center rounded-xl transition-colors hover:bg-black/[0.04]"
        style={{ minWidth: "3.5rem", gap: "0.0625rem", color: "var(--text-muted)" }}
      >
        <ArrowUp aria-hidden style={{ width: "1.125rem", height: "1.125rem" }} strokeWidth={1.8} />
        <span style={{ ...label, lineHeight: 1.2 }}>Top</span>
      </button>
      {divider}
      {next ? (
        <button
          type="button"
          onClick={() => onNavigate(next.id, "next")}
          aria-label={`Next section: ${next.title}`}
          className={`${half} justify-end text-right`}
          style={{ ...halfStyle, padding: "0 0.625rem 0 1rem" }}
        >
          <span className="min-w-0 flex flex-col items-end">
            <span style={label}>Next</span>
            <span className="truncate max-w-full" style={title}>{next.title}</span>
          </span>
          <ChevronRight aria-hidden className="shrink-0" style={chevron} strokeWidth={1.8} />
        </button>
      ) : (
        <span />
      )}
    </nav>
  );
}
