"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * The round chevron that collapses (and, on the main sidebar, re-expands) a
 * side panel: a small white circle with a hairline border and a soft shadow.
 *
 * One component so the main sidebar's edge toggle (`nav-bar.tsx`) and the
 * editors' side-rail panels — Agenda, Quality Review, the meeting guide, the
 * minutes drawers — cannot drift apart. Placement is the host's: pass
 * `className` to position it (the sidebar hangs it on its edge; the panels
 * keep it at the end of their title row).
 */
export function CollapseChevronButton({
  direction = "left",
  label,
  onClick,
  className,
  pressed,
}: {
  /** "left" collapses (‹), "right" expands (›). */
  direction?: "left" | "right";
  /** Accessible name and tooltip, e.g. "Close Agenda: Dec 13". */
  label: string;
  onClick: () => void;
  className?: string;
  /** For a toggle whose state is the pinned rail (the main sidebar). */
  pressed?: boolean;
}) {
  const Icon = direction === "left" ? ChevronLeft : ChevronRight;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-full border border-border-light bg-card text-text-muted shadow-sm transition-colors hover:bg-surface-low hover:text-text",
        className,
      )}
    >
      <Icon className="size-4" strokeWidth={2.25} aria-hidden />
    </button>
  );
}
