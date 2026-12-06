"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { NavPalette } from "@/lib/nav-theme";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** Wraps a nav target in a styled tooltip when the rail is collapsed to icons. */
export function RailLabel({
  show,
  label,
  children,
}: {
  show: boolean;
  label: string;
  children: ReactNode;
}) {
  if (!show) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * How far an inert nav target is dimmed.
 *
 * Shared with the sidebar's InertNavTarget so the two kinds of dead entry —
 * a link that does not navigate and a panel button that opens nothing — fade
 * by the same amount. A sidebar where some dead entries look deader than
 * others reads as a rendering bug rather than as a deliberate state.
 */
export const NAV_INERT_OPACITY = 0.45;

/**
 * A rail entry that opens a slide-out panel or a dialog rather than navigating.
 *
 * Help, "Do It For Me" and the platform-admin switch are the only ones, and
 * none of them shows route-based state: `isActive()` in the sidebar is
 * route-based, and these change no route, so a panel could sit on screen with
 * nothing in the sidebar saying where it came from. They borrow the route
 * items' active treatment — background, inset shadow, accent bar, brighter
 * foreground — so "this rail entry is what you are looking at" reads the same
 * whether the thing on screen is a page, a panel or a modal.
 *
 * Lives here rather than in nav-bar.tsx so components the sidebar renders can
 * draw their own trigger without importing the sidebar itself.
 */
export function PanelRailButton({
  palette,
  railMode,
  open,
  label,
  icon,
  tourTarget,
  onClick,
  inert = false,
}: {
  palette: NavPalette;
  railMode: boolean;
  open: boolean;
  label: string;
  icon: ReactNode;
  tourTarget?: string;
  onClick: () => void;
  /**
   * The panel behind this entry cannot open here — the /demo chrome, where
   * Help and "Do It For Me" both need a server. Drawn dimmed with no hover;
   * the caller's `onClick` still runs, and in the demo raises the "isn't in
   * the demo" dialog rather than swallowing the click — so it is not
   * marked disabled.
   */
  inert?: boolean;
}) {
  const { fg, fgActive, activeBg, activeBoxShadow } = palette;
  return (
    <RailLabel show={railMode} label={label}>
      <button
        {...(tourTarget ? { "data-tour": tourTarget } : {})}
        data-nav-row
        aria-expanded={open}
        onClick={onClick}
        className={cn(
          "relative flex h-12 items-center rounded-lg transition-colors",
          !inert && "hover:bg-[var(--nav-hover-bg)]",
          // Rail: a 48px square centred in the 64px rail, like the nav rows.
          railMode ? "mx-auto w-12 justify-center" : "w-full gap-3 px-3 text-left"
        )}
        style={{
          fontSize: "1rem",
          color: open ? fgActive : fg,
          background: open ? activeBg : undefined,
          boxShadow: open ? activeBoxShadow : undefined,
          ...(inert ? { opacity: NAV_INERT_OPACITY } : null),
        }}
      >
        <span style={{ color: open ? fgActive : fg }}>{icon}</span>
        {!railMode && (
          <span className={cn("leading-none whitespace-nowrap", open ? "font-medium" : "font-normal")}>
            {label}
          </span>
        )}
      </button>
    </RailLabel>
  );
}
