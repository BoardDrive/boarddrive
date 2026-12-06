"use client";

/**
 * The drag bar between Minutes Mode and the agenda.
 *
 * A hairline with a grip pill on it (it replaced a solid 28px strip of brand
 * ink with a vertical MINUTES label): the line thickens and turns brand blue on
 * hover and while dragging, the pill carries the "this moves" cue, and the two
 * flip arrows sit above and below it. Drag behaviour is the panel's own — this
 * only draws, and is given the pointer-down handler.
 */

import type { PointerEvent } from "react";
import { cn } from "@/lib/utils";
import type { MinutesDock } from "./MinutesModePanel";

/** Width of the grab area; the panel pads its content by half of it. */
export const SLIM_BAR_PX = 36;

function FlipButton({
  dock,
  otherSide,
  onToggleDock,
}: {
  dock: MinutesDock;
  otherSide: string;
  onToggleDock: () => void;
}) {
  return (
    <button
      type="button"
      // The bar starts a resize on pointer-down and flips on double-click; keep
      // both off the button so pressing it is only ever a flip.
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={onToggleDock}
      aria-label={`Move minutes panel to the ${otherSide}`}
      title={`Move minutes panel to the ${otherSide}`}
      className="flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-border bg-card text-text-muted shadow-sm transition-colors hover:bg-primary-100 hover:text-primary-900"
    >
      <svg className="size-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
        <path
          strokeLinecap="round"
          strokeLinejoin="round"
          d={dock === "left" ? "M13 17l5-5-5-5M6 17l5-5-5-5" : "M11 17l-5-5 5-5M18 17l-5-5 5-5"}
        />
      </svg>
    </button>
  );
}

export default function MinutesSlimBar({
  dock,
  otherSide,
  dragging,
  onToggleDock,
  onPointerDown,
}: {
  dock: MinutesDock;
  otherSide: string;
  dragging: boolean;
  onToggleDock: () => void;
  onPointerDown: (e: PointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      onPointerDown={onPointerDown}
      onDoubleClick={onToggleDock}
      // z-30: above the section band's backing (z-20), which reaches across the
      // body's side padding — and so under half of this bar, since the bar
      // overlaps into the panel. At z-10 that backing painted over the bar's
      // inner half and made the line look thinner beside the section header.
      className="group absolute bottom-0 top-0 z-30 flex cursor-col-resize select-none flex-col items-center justify-center gap-2.5"
      style={{
        width: `${SLIM_BAR_PX}px`,
        ...(dock === "left" ? { right: `-${SLIM_BAR_PX / 2}px` } : { left: `-${SLIM_BAR_PX / 2}px` }),
        // See the classic bar: without this a touch drag is claimed by the browser.
        touchAction: "none",
      }}
      title={`Drag to resize · double-click to move to the ${otherSide}`}
    >
      {/* The line itself. */}
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 left-1/2 -translate-x-1/2 transition-[width,background-color] duration-150",
          dragging ? "w-[3px] bg-primary-600" : "w-px bg-border group-hover:w-[3px] group-hover:bg-primary-500",
        )}
      />
      <span className="relative">
        <FlipButton dock={dock} otherSide={otherSide} onToggleDock={onToggleDock} />
      </span>
      {/* Grip: two columns of four dots, 10px corners to match the tiles beside it. */}
      <span
        aria-hidden
        className={cn(
          "relative grid w-8 grid-cols-2 place-content-center justify-items-center gap-1.5 rounded-lg border bg-card px-2 py-4 shadow-sm transition-colors",
          dragging ? "border-primary-600" : "border-border group-hover:border-primary-500",
        )}
      >
        {Array.from({ length: 8 }, (_, i) => (
          <span
            key={i}
            className={cn(
              "size-1 rounded-full transition-colors",
              dragging ? "bg-primary-700" : "bg-text-muted group-hover:bg-primary-700",
            )}
          />
        ))}
      </span>
      <span className="relative">
        <FlipButton dock={dock} otherSide={otherSide} onToggleDock={onToggleDock} />
      </span>
    </div>
  );
}
