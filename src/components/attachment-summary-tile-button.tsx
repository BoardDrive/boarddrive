"use client";

import { forwardRef } from "react";
import { Summary } from "lucide-react";

import { cn } from "@/lib/utils";
import { HOVER_LIFT } from "@/components/ui/button";

/**
 * The bordered square summary control on attachment rows in the immersive
 * Notes layout. (DocumentViewer's header uses the editors' 48px chrome tile
 * instead, to sit with the other controls in that row.)
 */
const AttachmentSummaryTileButton = forwardRef<
  HTMLButtonElement,
  {
    boardOnly: boolean;
    /** Taller square when the file row carries a description under the name. */
    twoLine?: boolean;
    /** Side panel / popover is open — same pressed read as hover wash. */
    pressed?: boolean;
    fileName: string;
    onClick?: () => void;
  }
>(function AttachmentSummaryTileButton(
  { boardOnly, twoLine = false, pressed = false, fileName, onClick, ...rest },
  ref,
) {
  const accent = boardOnly ? "var(--private)" : "var(--primary-700)";
  const tileSide = twoLine ? "3.25rem" : "2.5rem";
  const restingBg = boardOnly ? "var(--card)" : "var(--surface)";
  const activeBg = boardOnly ? "var(--private-bg)" : "var(--primary-100)";

  return (
    <button
      ref={ref}
      type="button"
      title="Generated summary of this file"
      aria-label={`Generated summary of ${fileName}`}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        "shrink-0 inline-flex items-center justify-center rounded-lg [box-shadow:var(--shadow-sm)]",
        HOVER_LIFT,
        "focus-visible:outline-2 focus-visible:outline-offset-2 active:scale-[0.96]",
        boardOnly ? "hover:bg-[var(--private-bg)]" : "hover:bg-[var(--primary-100)]",
      )}
      style={{
        width: tileSide,
        height: tileSide,
        background: pressed ? activeBg : restingBg,
        border: `1px solid ${boardOnly ? "var(--notes-private-border)" : "var(--border)"}`,
        color: "#17171a",
        outlineColor: accent,
      }}
      {...rest}
    >
      <Summary className="shrink-0" style={{ width: "50%", height: "50%" }} strokeWidth={1.5} />
    </button>
  );
});

export default AttachmentSummaryTileButton;
