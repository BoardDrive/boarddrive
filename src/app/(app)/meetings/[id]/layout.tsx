"use client";

import dynamic from "next/dynamic";
import type { ReactNode } from "react";

import { QuickNavProvider } from "./items/quick-nav-context";

/**
 * Holds the agenda quick-nav drawer (and its edge tabs) above both the
 * meeting editor and the item editor.
 *
 * Those two routes swap as you jump from an agenda row into an item and
 * back — anything rendered here survives that, so the drawer does not
 * replay its slide-in or lose scroll. The pages below publish what it
 * needs through `QuickNavProvider`; this layout fetches nothing.
 */
const AgendaQuickNavMount = dynamic(() => import("./items/agenda-quick-nav-mount"), {
  ssr: false,
});

export default function MeetingIdLayout({ children }: { children: ReactNode }) {
  return (
    <QuickNavProvider>
      <AgendaQuickNavMount />
      {children}
    </QuickNavProvider>
  );
}
