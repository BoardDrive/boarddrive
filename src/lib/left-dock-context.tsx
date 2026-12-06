"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

type DockPanelOptions = {
  /** When true (default), collapse the nav to an icon rail while this panel is open. */
  collapseNav?: boolean;
  /**
   * When true, the panel takes a dock slot (so `--panel-dock-left` is
   * published) but does not add its width to `--sidebar-width`.
   *
   * Set when the sheet fits in the margin beside a centred column: pushing
   * would move content the sheet was never going to cover. Every left sheet,
   * including Help and Do It For Me, pushes when it would overlap.
   */
  overlay?: boolean;
};

type DockPanel = {
  width: number;
  collapseNav: boolean;
  overlay: boolean;
};

/**
 * Tracks left-docked slide-out panels (AI quality review, agenda quick view,
 * AI minutes, help, Do It For Me). Open panels that would cover the page
 * shift it clear via --sidebar-width (see nav-bar.tsx) and dock immediately
 * right of the primary sidebar. Panels that set collapseNav also collapse
 * the nav to an icon rail when the window cannot hold nav, panel and a usable
 * page at once. The AI Minute Maker keeps the full sidebar.
 *
 * `pinnedRail` is the user's own collapse toggle (sidebar minimizer). It ORs
 * with panel-driven collapseNav so Agenda / AI Review still win while open,
 * and unpinning expands again once nothing else is holding the rail.
 */
interface LeftDockContextValue {
  railMode: boolean;
  /** True when the user pinned the icon rail via the sidebar minimizer. */
  pinnedRail: boolean;
  setPinnedRail(pinned: boolean): void;
  /** Width (px) of the widest open panel that pushes content; 0 when none are
   *  open. Overlay panels are excluded — they take no layout width. */
  panelWidth: number;
  /** Any panel open at all, including overlay ones. What decides whether
   *  --panel-dock-left is published. */
  docked: boolean;
  /**
   * True while Help, Do It For Me or the Meeting Guide is open. All dock at the same
   * `--panel-dock-left` as the Agenda / AI Review / AI Minutes quick-view
   * rails, so the two would otherwise paint on top of one another — the
   * quick-view rails read this to slide themselves away (and hide their idle
   * peek tabs) rather than fight Help/Command for the same strip of screen.
   */
  quickPanelsSuppressed: boolean;
  /**
   * True while a page shows the side-panel rail — the column of Agenda /
   * Quality Review / AI Minutes buttons that the nav draws as an extension of
   * itself (edge-tab.tsx). The nav widens by it and panels dock past it.
   */
  sideRail: boolean;
  setSideRail(id: string, present: boolean): void;
  /** One of the rail's own drawers is out — the rail and it join into one card. */
  railPanelOpen: boolean;
  setDockOpen(id: string, open: boolean, width?: number, options?: DockPanelOptions): void;
}

/** Fallback panel width when a caller doesn't specify one (matches the AI review panel). */
const DEFAULT_PANEL_WIDTH = 440;

/** Dock ids of the drawers the side-panel rail opens (edge-tab.tsx). */
const RAIL_PANEL_IDS = ["agenda-quick-nav", "ai-review", "minutes-drawers", "meeting-guide"];

const LeftDockContext = createContext<LeftDockContextValue>({
  railMode: false,
  pinnedRail: false,
  setPinnedRail: () => {},
  panelWidth: 0,
  docked: false,
  quickPanelsSuppressed: false,
  sideRail: false,
  setSideRail: () => {},
  railPanelOpen: false,
  setDockOpen: () => {},
});

export function LeftDockProvider({ children }: { children: ReactNode }) {
  const [openPanels, setOpenPanels] = useState<ReadonlyMap<string, DockPanel>>(new Map());
  const [pinnedRail, setPinnedRail] = useState(false);
  const [sideRails, setSideRails] = useState<ReadonlySet<string>>(new Set());

  const setSideRail = useCallback((id: string, present: boolean) => {
    setSideRails((prev) => {
      if (prev.has(id) === present) return prev;
      const next = new Set(prev);
      if (present) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);

  const setDockOpen = useCallback((
    id: string,
    open: boolean,
    width = DEFAULT_PANEL_WIDTH,
    options?: DockPanelOptions,
  ) => {
    const collapseNav = options?.collapseNav ?? true;
    const overlay = options?.overlay ?? false;
    setOpenPanels((prev) => {
      const existing = prev.get(id);
      if (open) {
        if (
          existing?.width === width &&
          existing.collapseNav === collapseNav &&
          existing.overlay === overlay
        ) {
          return prev;
        }
      } else if (!existing) {
        return prev;
      }
      const next = new Map(prev);
      if (open) next.set(id, { width, collapseNav, overlay });
      else next.delete(id);
      return next;
    });
  }, []);

  const value = useMemo<LeftDockContextValue>(() => {
    const pushing = [...openPanels.values()].filter((p) => !p.overlay);
    const panelForcesRail = [...openPanels.values()].some((p) => p.collapseNav);
    return {
      railMode: pinnedRail || panelForcesRail,
      pinnedRail,
      setPinnedRail,
      panelWidth: pushing.length > 0 ? Math.max(...pushing.map((p) => p.width)) : 0,
      docked: openPanels.size > 0,
      quickPanelsSuppressed:
        openPanels.has("help") || openPanels.has("command") || openPanels.has("meeting-guide"),
      sideRail: sideRails.size > 0,
      setSideRail,
      railPanelOpen: RAIL_PANEL_IDS.some((id) => openPanels.has(id)),
      setDockOpen,
    };
  }, [openPanels, pinnedRail, setDockOpen, sideRails, setSideRail]);

  return <LeftDockContext.Provider value={value}>{children}</LeftDockContext.Provider>;
}

export function useLeftDock(): LeftDockContextValue {
  return useContext(LeftDockContext);
}
