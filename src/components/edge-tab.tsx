"use client";

/**
 * The side-panel rail and its buttons.
 *
 * Two surfaces fill the rail — the item and agenda editors' Agenda / Quality
 * Review buttons (`agenda-quick-nav.tsx`) and the minutes editor's Agenda / AI
 * Minutes / Quality Review buttons (`minutes-drawers.tsx`) — and they are the
 * same control doing the same job, so the shape lives here rather than being
 * written twice.
 *
 * The rail is a tile of its own beside the nav (`nav-bar.tsx` draws it at
 * `SIDE_RAIL_HOST_ID`; the page's buttons are portaled into it). Every button
 * the page can offer is always there, whether or not its panel has anything in
 * it yet. A drawer slides out from behind the rail and joins its right edge,
 * so the two read as one card the sheet grew out of; the rail stays put. The
 * drawer is a white sheet in a gray frame, like a button on the rail, and the
 * open button's white bridges the frame into it. Each
 * button is an icon over a label of up to two lines ("Quality / Review"), the
 * open one tinted, and the rail's top is level with the page's back tile.
 */

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { LucideIcon } from "lucide-react";

import { SIDE_RAIL_HOST_ID } from "@/lib/ai-review-context";
import { useLeftDock } from "@/lib/left-dock-context";
import { cn } from "@/lib/utils";

function findHost(): HTMLElement | null {
  return typeof document === "undefined" ? null : document.getElementById(SIDE_RAIL_HOST_ID);
}

/**
 * Puts `children` (EdgeTabs) in the nav's rail, and asks the nav to draw the
 * rail while this is mounted. `id` names the page registering it.
 */
export function SideRail({
  id,
  children,
  className,
}: {
  id: string;
  children: ReactNode;
  /** On this surface's group of buttons — `mt-auto` sets one at the rail's foot. */
  className?: string;
}) {
  const { setSideRail } = useLeftDock();
  // A layout effect, not a plain one: the rail widens --sidebar-width (see
  // nav-bar.tsx), and registering after paint drew the page's first frame
  // under the rail, then shifted it sideways a frame later. From a layout
  // effect the nav re-renders and sets the width before anything paints.
  useLayoutEffect(() => {
    setSideRail(id, true);
    return () => setSideRail(id, false);
  }, [id, setSideRail]);

  // The nav renders the host on every page it draws, so it is normally there
  // already; watch for it in case this mounts first.
  const [host, setHost] = useState<HTMLElement | null>(findHost);
  useEffect(() => {
    if (host) return;
    const observer = new MutationObserver(() => {
      const el = findHost();
      if (el) setHost(el);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [host]);

  if (!host) return null;
  return createPortal(<div className={cn("flex flex-col gap-1.5", className)}>{children}</div>, host);
}

// rounded-lg: the same 10px corner as the back tile on the row the rail lines
// up with (CHROME_BUTTON_CLASS in editor-chrome.ts). Colours come from
// variables the rail host sets (nav-bar.tsx).
const TAB_CLASS = cn(
  "relative isolate flex w-full min-h-16 flex-col items-center justify-center gap-1 rounded-lg px-1 pb-2 pt-2.5 transition-colors duration-200 ease-out",
  // The open button's white, drawn as a layer behind the content that reaches
  // 6px past the button (across the rail's padding, to its edge) with a square
  // right side. It is always there and revealed with clip-path + opacity, so
  // the white grows out of the button on the compositor rather than the
  // button's width and corners snapping between two layouts.
  "before:pointer-events-none before:absolute before:inset-y-0 before:left-0 before:-right-1.5 before:-z-10 before:rounded-l-lg before:bg-card before:opacity-0 before:[clip-path:inset(0_100%_0_0)] before:transition-[clip-path,opacity] before:duration-[280ms] before:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:before:transition-none",
  // The bridge from an open button into its sheet: across the drawer frame's
  // 6px padding and 10px on into the sheet, which squares off the sheet's
  // rounded corner when the top button is the open one (and is white on
  // white anywhere lower). Every sheet pads its content well past 10px.
  // Always there and revealed left-to-right with clip-path on the same curve
  // and duration as the drawer's slide, so it keeps pace with the sheet
  // arriving under it instead of popping in after a delay.
  "after:pointer-events-none after:absolute after:inset-y-0 after:left-full after:-z-10 after:w-4 after:bg-card after:[clip-path:inset(0_100%_0_0)] after:transition-[clip-path] after:duration-[280ms] after:ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:after:transition-none",
);
/** Not open: quiet, lifting under the pointer. */
const TAB_IDLE_CLASS = "text-[var(--rail-fg)] hover:bg-[var(--rail-hover-bg)]";
/**
 * Its drawer is out: the sheet's white, square on the right and reaching past
 * the rail's padding (6px) to its edge, so the button runs
 * straight into the open sheet like a tab into its page.
 */
const TAB_OPEN_CLASS =
  "text-primary-900 before:opacity-100 before:[clip-path:inset(0)] after:[clip-path:inset(0)]";
/**
 * `tone="dark"`, open: a navy tile of its own, the meeting player's colour.
 * Unlike the white open tab it does not bridge into what is beside it — it
 * switches something on rather than opening a sheet.
 */
const TAB_OPEN_DARK_CLASS =
  "text-white before:right-0 before:rounded-lg before:bg-primary-900 before:opacity-100 before:[clip-path:inset(0)]";
const TAB_LABEL_CLASS =
  "line-clamp-2 text-center text-[0.6875rem] font-semibold leading-tight";

/**
 * A drawer beside the rail, from `md` up: a gray frame in the rail's colours, shadowless like the rail while a sheet is out
 * (published by nav-bar.tsx), joined onto the rail's right edge, around a white
 * sheet — the same white-on-gray as the open button, whose top it is level with.
 */
export const RAIL_SHEET_FRAME_CLASS =
  "md:rounded-lg md:rounded-l-none md:bg-[var(--side-rail-bg)] md:p-1.5";
/** The white sheet inside `RAIL_SHEET_FRAME_CLASS`. */
export const RAIL_SHEET_CLASS = "bg-card md:overflow-hidden md:rounded-lg";
/**
 * A sheet's title row. The divider under it stops short of the sheet's edges
 * (margin, not padding), so it reads as a rule inside the sheet.
 */
export const RAIL_SHEET_HEADER_CLASS =
  "mx-5 flex items-center gap-2 border-b border-border-light py-3.5";

export interface EdgeTabProps {
  /** Up to two short lines; it wraps at a space ("Quality Review"). */
  label: string;
  /** What the button is, at a glance: drawn above the label. */
  icon: LucideIcon;
  /** Is this button's own drawer the one currently out? */
  open: boolean;
  onClick: () => void;
  ariaLabel: string;
  /**
   * A count riding the button's corner — how many review findings are still
   * waiting on someone. Omitted or zero hides it; the button is the same size
   * either way.
   */
  badge?: number;
  onPointerEnter?: () => void;
  onPointerDown?: () => void;
  onFocus?: () => void;
  /** `data-tour` value, so a guided tour can point at this button. */
  tourTarget?: string;
  /** Open colour: the sheet's white (default) or the player's navy. */
  tone?: "sheet" | "dark";
}

export function EdgeTab({
  label,
  icon: Icon,
  open,
  onClick,
  ariaLabel,
  badge,
  onPointerEnter,
  onPointerDown,
  onFocus,
  tourTarget,
  tone = "sheet",
}: EdgeTabProps) {
  const showBadge = badge != null && badge > 0;
  return (
    <button
      type="button"
      onClick={onClick}
      onPointerEnter={onPointerEnter}
      onPointerDown={onPointerDown}
      onFocus={onFocus}
      data-tour={tourTarget}
      aria-label={ariaLabel}
      aria-expanded={open}
      className={cn(
        TAB_CLASS,
        !open
          ? TAB_IDLE_CLASS
          : tone === "dark"
            ? TAB_OPEN_DARK_CLASS
            : TAB_OPEN_CLASS
      )}
    >
      <Icon className="size-5 shrink-0" strokeWidth={1.9} aria-hidden="true" />
      <span className={TAB_LABEL_CLASS}>{label}</span>
      {/* In the corner, out of the layout, so a button gaining or losing a
          count never changes size. Two digits at most — both reviews cap
          their findings well under 100. */}
      {showBadge && (
        <span
          className="absolute right-1 top-1 min-w-[1.125rem] rounded-full bg-danger px-1 text-center text-[0.625rem] font-bold leading-[1.125rem] tabular-nums text-white"
          aria-hidden="true"
        >
          {badge}
        </span>
      )}
    </button>
  );
}
