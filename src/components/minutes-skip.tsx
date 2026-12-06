"use client";

/**
 * Skipping an agenda item in the minutes.
 *
 * An item can be on the agenda and still not belong in the minutes — a pledge
 * of allegiance, or an item a section-level consent motion already covers.
 * The trash button marks it skipped: the item's tile turns the private pink,
 * its content area is replaced by SKIPPED_MESSAGE, and the exports leave it
 * out. Nothing typed is deleted; the same button (now an undo) brings it back.
 *
 * Shared by the four minutes editors so the button, the pink and the message
 * cannot drift apart. The flag itself lives in `item_minutes.skipped`.
 */

import { useState } from "react";
import { CircleX, Undo2 } from "lucide-react";

import { cn } from "@/lib/utils";

export const SKIPPED_MESSAGE =
  "This item content will be skipped and not included in the minutes export.";

/** The pink the item editor's private content tile wears. */
export const SKIPPED_TILE_BACKGROUND = "var(--private-bg-soft)";

export function SkipItemButton({
  skipped,
  onToggle,
  itemTitle,
  className,
}: {
  skipped: boolean;
  onToggle: () => void;
  /** For the accessible name only. */
  itemTitle?: string;
  className?: string;
}) {
  const Icon = skipped ? Undo2 : CircleX;
  const label = skipped
    ? "Include this item in the minutes again"
    : "Skip this item — leave it out of the minutes";
  const [hovered, setHovered] = useState(false);
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      // Alt+arrow moves the Cards deck; a focused button must not swallow it.
      onKeyDown={(e) => e.stopPropagation()}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-label={itemTitle ? `${label}: ${itemTitle}` : label}
      aria-pressed={skipped}
      data-tour="minutes-skip"
      title={label}
      className={cn(
        "inline-flex size-9 shrink-0 items-center justify-center rounded-lg transition-colors",
        skipped
          ? "bg-[rgba(0,0,0,0.06)] text-[var(--private)] hover:bg-[rgba(0,0,0,0.11)]"
          : "bg-[rgba(0,0,0,0.06)] text-text hover:bg-[rgba(0,0,0,0.11)]",
        className,
      )}
    >
      <Icon
        aria-hidden
        className="size-4 transition-colors"
        strokeWidth={2}
        style={!skipped && hovered ? { color: "var(--color-destructive)" } : undefined}
      />
    </button>
  );
}

/** Where a skipped item's fields would be — centered, in red. */
export function SkippedItemMessage({ className }: { className?: string }) {
  return (
    <div
      role="status"
      className={cn("flex items-center justify-center px-6 py-10 text-center", className)}
    >
      <p className="max-w-md text-base font-medium leading-snug text-danger">{SKIPPED_MESSAGE}</p>
    </div>
  );
}
