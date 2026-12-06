"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";

import type { Meeting } from "@/lib/types";
import type { MeetingToolFlags, StatusOption } from "../edit/meeting-menu-types";
import type { QuickNavSection } from "./agenda-quick-nav";

/**
 * The seam that lets the quick-nav drawer outlive the page it was opened from.
 *
 * The drawer renders in `meetings/[id]/layout.tsx`, above both the meeting
 * editor and the `[itemId]` segment, so navigating between the agenda and its
 * items — or between items — leaves it mounted: no re-entry animation, no lost
 * scroll position, no flicker. But everything it needs comes from the page
 * below it: the outline arrives in that page's payload, and the "flush before
 * you leave" callback belongs to the editor's own autosave.
 *
 * So the page pushes, rather than the layout pulling. `useRegisterQuickNav`
 * hands up the outline, which item is open (or null on the agenda page), and
 * the flush; the drawer reads it. Two rules make that safe across a navigation:
 *
 *   - the value is NOT cleared when a page unmounts. Between the old editor
 *     leaving and the new one arriving there is a frame with no page at all,
 *     and clearing would empty the drawer for exactly that long.
 *   - a different meeting DOES clear it, since its outline is genuinely
 *     stale — see `meetingId` on the registration.
 */

export interface QuickNavState {
  meetingId: string;
  meetingDate: string;
  prefix: string;
  sections: QuickNavSection[];
  /** Null on the meeting editor — nothing in the list is "the open item". */
  currentItemId: string | null;
  qualityReviewAvailable: boolean;
}

/**
 * Header actions the quick-view drawer mirrors from the meeting editor:
 * Details / View / Print / Tools. Lives in context so the drawer (which
 * outlives the page) can render them anchored to its own header buttons.
 */
export interface QuickNavToolsBridge {
  viewHref: string;
  /** Superuser only — opens the edit-page Details dialog. */
  onOpenDetails: (() => void) | null;
  print: {
    meetingId: string;
    isAdminOrAbove: boolean;
    showSummaryPdf: boolean;
    hasApprovedMinutes: boolean;
    onSelectPacket: (mode: "board" | "public") => void;
    /** Prefetch packet options when the Print menu opens. */
    onOpen?: () => void;
  };
  panelClass: string;
  isSuperuser: boolean;
  isAdminOrAbove: boolean;
  /** Present for superusers — powers the gear Tools menu. */
  toolsMenu: {
    meeting: Meeting;
    setMeeting: Dispatch<SetStateAction<Meeting>>;
    statusOptions: StatusOption[];
    flags: MeetingToolFlags;
    onUploadMinutes: () => void;
    onDeleteMeeting: () => void;
  } | null;
}

interface QuickNavContextValue {
  state: QuickNavState | null;
  register: (next: QuickNavState) => void;
  /** Runs the current editor's pending save, if there is an editor. */
  flush: () => Promise<void>;
  setFlush: (fn: () => Promise<void>) => void;
  toolsBridge: QuickNavToolsBridge | null;
  setToolsBridge: (bridge: QuickNavToolsBridge | null) => void;
  /**
   * When the meeting editor is mounted, its "open add-item for section" handler.
   * Quick-view "+" calls `requestAddItem` so the wizard opens in place instead
   * of navigating away and back.
   */
  setAddItemHandler: (fn: ((sectionId: string) => void) | null) => void;
  /** Returns true when the meeting editor handled the add in place. */
  requestAddItem: (sectionId: string) => boolean;
  /** The editor's "open this section and center it" handler, while mounted. */
  setFocusSectionHandler: (fn: ((sectionId: string) => void) | null) => void;
  /** Returns true when the meeting editor handled it in place. */
  requestFocusSection: (sectionId: string) => boolean;
}

const QuickNavContext = createContext<QuickNavContextValue | null>(null);

export function QuickNavProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<QuickNavState | null>(null);
  const [toolsBridge, setToolsBridgeState] = useState<QuickNavToolsBridge | null>(null);
  const flushRef = useRef<() => Promise<void>>(async () => {});
  const addItemHandlerRef = useRef<((sectionId: string) => void) | null>(null);
  const focusSectionHandlerRef = useRef<((sectionId: string) => void) | null>(null);

  const register = useCallback((next: QuickNavState) => {
    setState((prev) => {
      // Same everything: keep the old object so the drawer does not re-render
      // on every keystroke in the editor above it.
      if (
        prev &&
        prev.meetingId === next.meetingId &&
        prev.currentItemId === next.currentItemId &&
        prev.qualityReviewAvailable === next.qualityReviewAvailable &&
        prev.sections === next.sections
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const setFlush = useCallback((fn: () => Promise<void>) => {
    flushRef.current = fn;
  }, []);

  const flush = useCallback(() => flushRef.current(), []);

  // Pages push a fresh bridge object every render (handlers close over latest
  // state). Always replace — the drawer only needs the latest callbacks.
  const setToolsBridge = useCallback((bridge: QuickNavToolsBridge | null) => {
    setToolsBridgeState(bridge);
  }, []);

  const setAddItemHandler = useCallback((fn: ((sectionId: string) => void) | null) => {
    addItemHandlerRef.current = fn;
  }, []);

  const setFocusSectionHandler = useCallback((fn: ((sectionId: string) => void) | null) => {
    focusSectionHandlerRef.current = fn;
  }, []);

  const requestFocusSection = useCallback((sectionId: string) => {
    const handler = focusSectionHandlerRef.current;
    if (!handler) return false;
    handler(sectionId);
    return true;
  }, []);

  const requestAddItem = useCallback((sectionId: string) => {
    const handler = addItemHandlerRef.current;
    if (!handler) return false;
    handler(sectionId);
    return true;
  }, []);

  const value = useMemo(
    () => ({
      state,
      register,
      flush,
      setFlush,
      toolsBridge,
      setToolsBridge,
      setAddItemHandler,
      requestAddItem,
      setFocusSectionHandler,
      requestFocusSection,
    }),
    [
      state,
      register,
      flush,
      setFlush,
      toolsBridge,
      setToolsBridge,
      setAddItemHandler,
      requestAddItem,
      setFocusSectionHandler,
      requestFocusSection,
    ],
  );

  return <QuickNavContext.Provider value={value}>{children}</QuickNavContext.Provider>;
}

/** Read side — the drawer. Null outside the provider, so it renders nothing. */
export function useQuickNav(): QuickNavContextValue | null {
  return useContext(QuickNavContext);
}

/**
 * Write side — the meeting or item editor. Publishes what the drawer needs
 * and keeps the flush callback current, without rendering the drawer itself.
 */
export function useRegisterQuickNav(
  next: QuickNavState | null,
  flush: () => Promise<void>,
) {
  const ctx = useContext(QuickNavContext);
  const register = ctx?.register;
  const setFlush = ctx?.setFlush;

  useEffect(() => {
    if (!setFlush) return;
    setFlush(flush);
  }, [setFlush, flush]);

  useEffect(() => {
    if (!register || !next) return;
    register(next);
  }, [register, next]);
}

/**
 * Publish the Tools menu props the quick-view hamburger needs. Cleared on
 * unmount so a page without tools does not leave a stale bridge behind.
 */
export function useRegisterQuickNavTools(bridge: QuickNavToolsBridge | null) {
  const ctx = useContext(QuickNavContext);
  const setToolsBridge = ctx?.setToolsBridge;

  useEffect(() => {
    if (!setToolsBridge) return;
    setToolsBridge(bridge);
  }, [setToolsBridge, bridge]);

  useEffect(() => {
    if (!setToolsBridge) return;
    return () => setToolsBridge(null);
  }, [setToolsBridge]);
}
