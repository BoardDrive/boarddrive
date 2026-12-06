"use client";

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

/**
 * Open state for the Meeting Guide shelf (src/components/meeting-guide-shelf.tsx).
 *
 * Lives in AppShell, above both places the shelf is drawn — AppShell itself
 * for a district session, and DemoChrome for /demo, which needs the demo's own
 * RoleProvider — so either shelf and the agenda viewer agree on one state.
 *
 * Closed, the shelf is its Guide edge tab; open, it is docked beside the nav.
 *
 * `minutesMode` is the agenda viewer reporting that Minutes Mode is open. The
 * guide is drawn there only then, and the viewer drops `?minutes=1` from the
 * URL once it has opened the panel, so the URL cannot answer it.
 */
interface MeetingGuideContextValue {
  open: boolean;
  /** Latches on, like HelpContext's: decides whether the spotlight chunk loads. */
  everOpened: boolean;
  openGuide(): void;
  closeGuide(): void;
  minutesMode: boolean;
  setMinutesMode(open: boolean): void;
}

const MeetingGuideContext = createContext<MeetingGuideContextValue>({
  open: false,
  everOpened: false,
  openGuide: () => {},
  closeGuide: () => {},
  minutesMode: false,
  setMinutesMode: () => {},
});

export function MeetingGuideProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [everOpened, setEverOpened] = useState(false);
  const [minutesMode, setMinutesMode] = useState(false);

  const openGuide = useCallback(() => {
    setOpen(true);
    setEverOpened(true);
  }, []);
  const closeGuide = useCallback(() => setOpen(false), []);

  const value = useMemo(
    () => ({ open, everOpened, openGuide, closeGuide, minutesMode, setMinutesMode }),
    [open, everOpened, openGuide, closeGuide, minutesMode]
  );

  return <MeetingGuideContext.Provider value={value}>{children}</MeetingGuideContext.Provider>;
}

export function useMeetingGuide() {
  return useContext(MeetingGuideContext);
}
