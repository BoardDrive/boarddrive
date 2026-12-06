"use client";

import dynamic from "next/dynamic";
import { useHelp } from "@/lib/help-context";
import { useCommandPanel } from "@/lib/command-context";
import { useMeetingGuide } from "@/lib/meeting-guide-context";

/**
 * Holds the help UI out of the app-wide bundle until someone asks for help.
 *
 * HelpPanel and HelpSpotlight are the only reason framer-motion was in the root
 * layout, which put ~40 kB gzipped on every route in the app — including the
 * login and public archive pages, where help has no trigger at all. HelpPanel
 * is dormant until the nav bar's Help button calls openPanel(), so nothing
 * here needs to exist before that click.
 *
 * HelpPanel is gated on `everOpened` rather than `open` so that closing help
 * keeps the panel mounted, preserving its AnimatePresence exit animation and
 * avoiding a re-fetch of the chunk on the next open.
 *
 * HelpSpotlight has its own, wider gate: it reacts to the "help-spotlight"
 * window event, and `spotlightTarget()` now has two callers — HelpPanel's own
 * "Show me", and the Do It For Me panel's fallback offering the same action
 * for an unmatched request (`command-panel.tsx`'s `UnknownProposal`). A
 * session that only ever opens Do It For Me and never Help would otherwise
 * have no listener mounted when it dispatches the event. Mounting on either
 * panel's `everOpened` keeps the spotlight chunk out of the bundle until one
 * of the two surfaces that can actually need it has been used. The Meeting
 * Guide's Show me is a third caller, so its `everOpened` counts too.
 */
const HelpPanel = dynamic(() => import("./help-panel"), { ssr: false });
const HelpSpotlight = dynamic(() => import("./help-spotlight"), { ssr: false });

export default function HelpMount() {
  const { everOpened: helpEverOpened } = useHelp();
  const { everOpened: commandEverOpened } = useCommandPanel();
  const { everOpened: guideEverOpened } = useMeetingGuide();
  return (
    <>
      {helpEverOpened && <HelpPanel />}
      {(helpEverOpened || commandEverOpened || guideEverOpened) && <HelpSpotlight />}
    </>
  );
}
