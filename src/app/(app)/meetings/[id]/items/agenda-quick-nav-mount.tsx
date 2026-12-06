"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

import AgendaQuickNav from "./agenda-quick-nav";
import { useQuickNav } from "./quick-nav-context";
import { isAgendaEditorSurface, useAiReviewContext } from "@/lib/ai-review-context";

/** Same key AgendaQuickNav uses to remember open across item jumps. */
const OPEN_KEY = "bd-quick-nav-open";

/**
 * Renders the drawer from whatever the page below has published.
 *
 * Split from the layout so the layout stays a plain shell: this is the piece
 * that reads the context, and it renders nothing at all until a page has
 * registered — including for a district without the beta, where `enabled` is
 * false and the drawer never appears.
 *
 * The meeting layout also wraps the public agenda viewer (`/meetings/[id]`).
 * Quick-nav state deliberately survives editor unmounts so item↔agenda jumps
 * keep the drawer open — but the viewer is not an editor surface, so we hide
 * here and clear the remembered open flag + any AI Review panel.
 */
export default function AgendaQuickNavMount() {
  const ctx = useQuickNav();
  const state = ctx?.state;
  const pathname = usePathname();
  const { closePanel } = useAiReviewContext();

  const onEditorSurface = isAgendaEditorSurface(pathname);

  useEffect(() => {
    if (onEditorSurface) return;
    try {
      sessionStorage.setItem(OPEN_KEY, "0");
    } catch {
      // Private mode — ignore.
    }
    closePanel();
  }, [onEditorSurface, closePanel]);

  if (!onEditorSurface) return null;
  if (!ctx || !state || state.sections.length === 0) return null;

  return (
    <AgendaQuickNav
      sections={state.sections}
      currentItemId={state.currentItemId}
      meetingId={state.meetingId}
      meetingDate={state.meetingDate}
      prefix={state.prefix}
      qualityReviewAvailable={state.qualityReviewAvailable}
      onBeforeNavigate={ctx.flush}
    />
  );
}
