"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/** Width of the help slide-out, matching the review panel's convention. */
export const HELP_PANEL_WIDTH = 440;

export type HelpPanelMode = "browse" | "ask";

interface HelpContextValue {
  open: boolean;
  mode: HelpPanelMode;
  /** Topic to expand when the panel opens — set when something deep-links in. */
  focusTopicId: string | null;
  /**
   * True once help has been opened at least once this session. Latches on and
   * never clears: HelpMount uses it to decide whether the help UI is worth
   * downloading, and unmounting the panel again would throw away its close
   * animation and reload the chunk on the next open.
   */
  everOpened: boolean;
  openPanel(mode?: HelpPanelMode, topicId?: string): void;
  closePanel(): void;
  setMode(mode: HelpPanelMode): void;
}

const HelpContext = createContext<HelpContextValue>({
  open: false,
  mode: "browse",
  focusTopicId: null,
  everOpened: false,
  openPanel: () => {},
  closePanel: () => {},
  setMode: () => {},
});

export function HelpProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<HelpPanelMode>("browse");
  const [focusTopicId, setFocusTopicId] = useState<string | null>(null);
  const [everOpened, setEverOpened] = useState(false);

  const openPanel = useCallback((nextMode: HelpPanelMode = "browse", topicId?: string) => {
    setMode(nextMode);
    setFocusTopicId(topicId ?? null);
    setOpen(true);
    setEverOpened(true);
  }, []);

  const closePanel = useCallback(() => {
    setOpen(false);
    setFocusTopicId(null);
  }, []);

  const value = useMemo(
    () => ({ open, mode, focusTopicId, everOpened, openPanel, closePanel, setMode }),
    [open, mode, focusTopicId, everOpened, openPanel, closePanel]
  );

  return <HelpContext.Provider value={value}>{children}</HelpContext.Provider>;
}

export function useHelp() {
  return useContext(HelpContext);
}

/**
 * Starts the current page's guided tour, optionally on a specific step.
 *
 * Tours are per-page components listening for a "start-tour" event, so this
 * only reaches a tour mounted on the route the user is already on — the caller
 * is responsible for navigating first when the topic points elsewhere.
 */
export function startTour(startAtTarget?: string) {
  window.dispatchEvent(new CustomEvent("start-tour", { detail: { startAtTarget } }));
}

/**
 * Rings a single control without opening the full step-by-step tour — for
 * "Show me" from a help topic, where the explanation is already on screen in
 * the help panel and a second copy of it in a tour tooltip would be redundant.
 * Only reaches a target mounted on the route the user is already on; the
 * caller navigates first when the topic points elsewhere.
 *
 * `origin` is the viewport point the attention swirl flies from (typically the
 * Show me click). When omitted, the spotlight picks the help panel's right edge.
 *
 * `openTrigger` is a data-tour value to highlight and click open first, for
 * targets that only exist in the DOM inside an open menu (e.g. Publish in the
 * Tools dropdown). The spotlight comets to the trigger, rings it, opens the
 * menu, then comets to the nested target — and closes the menu again on
 * dismiss if it's still open. Pass the same value as `target` to ring and
 * click a single control with no second hop (e.g. expand a collapsed panel).
 */
export function spotlightTarget(
  target: string,
  opts?: { origin?: { x: number; y: number }; openTrigger?: string }
) {
  window.dispatchEvent(
    new CustomEvent("help-spotlight", {
      detail: { target, origin: opts?.origin, openTrigger: opts?.openTrigger },
    })
  );
}
