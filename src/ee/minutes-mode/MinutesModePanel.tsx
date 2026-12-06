"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import {
  type Vote,
  type MotionResult,
  type BoardMember,
} from "@/components/motion-vote-grid";
import { itemStarKey, sectionStarKey } from "@/lib/motion-star";
import { hasVoteActivity } from "@/lib/minutes-motion";
import { carriedAbsences, propagateAbsence, votesWithCarriedAbsences } from "@/lib/minutes-absence";
import { type RecordedAtField } from "@/components/recorded-at";
import {
  formatRecordedAt,
  toTimeInputValue,
  timeInputToInstant,
  isRecordingPending,
} from "@/lib/minutes-recorded-time";
import type { Meeting } from "@/lib/types";
import { prefetchMinutesMode } from "./prefetch";
import type { PagerSection } from "@/lib/section-neighbors";
import { useRole } from "@/lib/role-context";
import MinutesListStyleColumn from "./MinutesListStyleColumn";
import MinutesSlimBar, { SLIM_BAR_PX } from "./MinutesSlimBar";

interface ItemMinutesData {
  notes: string;
  motionText: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
  /** Items only: left out of the minutes (see @/components/minutes-skip). */
  skipped?: boolean;
}

// Mirrors ItemMinutesData — sections track the same motion/vote shape for their
// recommended action (sections.motion).
type SectionMinutesData = ItemMinutesData;

/** Which side of the agenda content the panel is docked on. */
export type MinutesDock = "left" | "right";

interface Props {
  meeting: Meeting;
  prefix: string;
  activeSectionId: string | null;
  /**
   * The section after the one on screen, resolved by the viewer from the list
   * IT navigates. Taken as a prop rather than derived here is what keeps the
   * two columns in lockstep: this panel is bound to whatever section the
   * agenda is showing, so both must agree on what "next" means. No `prevSection`
   * twin — the panel's own pager (below) never renders a Previous button.
   */
  nextSection: PagerSection | null;
  onNavigateSection: (sectionId: string, direction: "prev" | "next") => void;
  onClose: () => void;
  dock: MinutesDock;
  onToggleDock: () => void;
  /** Notes style: titles set like the agenda's, and a green current item. */
  notes?: boolean;
  /**
   * The viewer draws one pager for both panes (Notes style). The panel leaves
   * its own out and hands the viewer its navigate and scroll-to-top through
   * `controlRef`, so the shared pager still saves pending minutes and keeps
   * the panel's scroll memory exactly as the panel's own pager did.
   */
  sharedPager?: boolean;
  controlRef?: MutableRefObject<MinutesPanelControl | null>;
  /** Told which item is being minuted (null when none / on close). */
  onActiveItemChange?: (itemId: string | null) => void;
  /** Told when the section's own notes/motion are being minuted instead. */
  onSectionActiveChange?: (active: boolean) => void;
  /** The secretary moved to a different item / to the section's notes. */
  onItemPicked?: (itemId: string) => void;
  onSectionPicked?: () => void;
}

/** What the panel lends the viewer's shared pager. */
export interface MinutesPanelControl {
  navigate: (sectionId: string, direction: "prev" | "next") => void;
  scrollToTop: () => void;
}

const EMPTY_ITEM: ItemMinutesData = {
  notes: "",
  motionText: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
};

const EMPTY_SECTION: SectionMinutesData = {
  notes: "",
  motionText: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
};

/**
 * A motion's state as its grid should show it: an untouched motion picks up
 * the absences carried from the last recorded roll call or vote (see
 * @/lib/minutes-absence).
 */
function withCarried(value: ItemMinutesData, carried: string[] | undefined): ItemMinutesData {
  const votes = votesWithCarriedAbsences(value.votes, carried);
  return votes === value.votes ? value : { ...value, votes };
}

/**
 * The grid's patch, with the carried absences made real on the first
 * vote-bearing write. A votes patch already carries them (the grid built it
 * from the shown map); a result set on a voice vote with no individual marks
 * would otherwise save an empty map and lose who was absent from the record.
 */
function materializeCarried(
  patch: Partial<ItemMinutesData>,
  stored: ItemMinutesData,
  shown: ItemMinutesData,
): Partial<ItemMinutesData> {
  if (patch.votes !== undefined || patch.motionResult === undefined) return patch;
  if (shown.votes === stored.votes) return patch;
  return { ...patch, votes: shown.votes };
}

export default function MinutesModePanel({
  meeting,
  prefix,
  activeSectionId,
  nextSection,
  onNavigateSection,
  onClose,
  dock,
  onToggleDock,
  notes = false,
  sharedPager = false,
  controlRef,
  onActiveItemChange,
  onSectionActiveChange,
  onItemPicked,
  onSectionPicked,
}: Props) {
  const { timeZone } = useRole();
  const currentSection = useMemo(
    () => meeting.sections.find((s) => s.id === activeSectionId) ?? meeting.sections[0] ?? null,
    [meeting, activeSectionId]
  );
  const [data, setData] = useState<Record<string, ItemMinutesData>>({});
  // When the board acted, keyed by item / section id. Deliberately separate
  // from ItemMinutesData: that object is PUT verbatim as the request body, and
  // `votedAt` is the server's to decide, never the client's to send.
  const [votedAt, setVotedAt] = useState<Record<string, string | null>>({});
  const [sectionVotedAt, setSectionVotedAt] = useState<Record<string, string | null>>({});
  const [members, setMembers] = useState<BoardMember[]>([]);
  const [votesLastMemberId, setVotesLastMemberId] = useState<string | null>(null);
  // Who votes first on each motion, keyed by section/item id. Resolved server-
  // side against the whole agenda (see /api/meetings/[id]/minutes-mode) — the
  // viewer's copy of the meeting is still hydrating when this panel opens, and
  // deriving the rotation from it would star the wrong members for a beat.
  const [starAssignments, setStarAssignments] = useState<Record<string, string>>({});
  // Whether an untouched field falls back to the agenda's description. Held
  // until the load answers; a failed load leaves the default (off).
  const [seedFromAgenda, setSeedFromAgenda] = useState(false);
  const [motionsInNotes, setMotionsInNotes] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // Set while the bar is being dragged: the bar draws its active state from it,
  // and the body keeps the resize cursor for the length of the drag.
  const [dragging, setDragging] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  // Panel sizing targets the content area the panel SHARES with the agenda:
  // default = 50% of it (an even split), clamped between 280px (readable
  // minimum) and 80% (don't fully cover the agenda). SSR fallback is 800px; the
  // real value is applied on mount in the effect below.
  const PANEL_MIN_PX = 280;
  const panelRef = useRef<HTMLElement>(null);
  // Measured, not assumed. This used to subtract a hardcoded 21.6rem for the
  // agenda sidebar, which stopped being true the moment that sidebar could
  // collapse to nothing — the panel then clamped itself against ~350px of
  // width that was no longer occupied. Ask the row how much space its other
  // children actually take instead, so a collapsed sidebar, a rail, or no
  // sidebar at all are all just smaller numbers rather than new cases.
  // Memoized only so the resize effect below can depend on it honestly: it
  // reads the DOM and refs, never component state, so the empty dep list is
  // accurate.
  const getContentAreaWidth = useCallback(() => {
    if (typeof window === "undefined") return 1600;
    const panel = panelRef.current;
    const row = panel?.parentElement;
    if (!panel || !row) return window.innerWidth;
    let occupied = 0;
    for (const child of Array.from(row.children)) {
      // The panel's own width and the agenda column's are the two things being
      // divided up — everything else is what's left to divide them within.
      if (child === panel || child.id === "agenda-content") continue;
      occupied += child.getBoundingClientRect().width;
    }
    return Math.max(0, row.clientWidth - occupied);
  }, []);
  const getMaxPanelWidth = useCallback(
    () => (typeof window === "undefined" ? 800 : Math.round(getContentAreaWidth() * 0.8)),
    [getContentAreaWidth]
  );
  const getDefaultPanelWidth = () =>
    typeof window === "undefined"
      ? 800
      : Math.min(getMaxPanelWidth(), Math.max(PANEL_MIN_PX, Math.round(getContentAreaWidth() * 0.5)));

  const [panelWidth, setPanelWidth] = useState(800);
  const isResizing = useRef(false);
  const resizeStartX = useRef(0);
  const resizeStartWidth = useRef(800);

  // On mount, apply the viewport-relative default. Runs once.
  useEffect(() => {
    const w = getDefaultPanelWidth();
    setPanelWidth(w);
    resizeStartWidth.current = w;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onMouseMove = (e: PointerEvent) => {
      if (!isResizing.current) return;
      // The handle always sits on the edge facing the agenda, so "outward" is
      // a different direction on each side. Flipping the handle's CSS without
      // flipping this sign gives a grip that SHRINKS the panel when dragged
      // away from the content — which reads as a broken control rather than a
      // mirrored one.
      const delta =
        dock === "left" ? e.clientX - resizeStartX.current : resizeStartX.current - e.clientX;
      setPanelWidth(
        Math.min(getMaxPanelWidth(), Math.max(PANEL_MIN_PX, resizeStartWidth.current + delta))
      );
    };
    const onMouseUp = () => {
      isResizing.current = false;
      setDragging(false);
    };
    // Pointer events, not mouse events: a finger on a touch screen never
    // produces mousemove, so the bar could be tapped but not dragged.
    window.addEventListener("pointermove", onMouseMove);
    window.addEventListener("pointerup", onMouseUp);
    window.addEventListener("pointercancel", onMouseUp);
    return () => {
      window.removeEventListener("pointermove", onMouseMove);
      window.removeEventListener("pointerup", onMouseUp);
      window.removeEventListener("pointercancel", onMouseUp);
    };
  }, [getMaxPanelWidth, dock]);

  // While dragging, keep the resize cursor and stop text selecting even when
  // the pointer leaves the bar (it is only 20-28px wide).
  useEffect(() => {
    if (!dragging) return;
    const { cursor, userSelect } = document.body.style;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      document.body.style.cursor = cursor;
      document.body.style.userSelect = userSelect;
    };
  }, [dragging]);

  const bodyRef = useRef<HTMLDivElement>(null);
  /**
   * Where the secretary was in each section's notes when they left it, so the
   * pager's Previous puts them back rather than at the top of notes they have
   * already taken. Only a backwards move through the pager consults it — a
   * section change driven from the agenda column is a decision to go
   * somewhere, and starts that column at the top.
   */
  const panelScrollRef = useRef<Map<string, number>>(new Map());
  const panelRestoreRef = useRef<number | null>(null);

  const dataRef = useRef(data);
  dataRef.current = data;
  const dirtyRef = useRef<Set<string>>(new Set());
  const timersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Section-level minutes — parallel to per-item state. Keyed by sectionId,
  // holds the live notes + motion/vote data being captured during the meeting.
  const [sectionData, setSectionData] = useState<Record<string, SectionMinutesData>>({});
  const sectionDataRef = useRef(sectionData);
  sectionDataRef.current = sectionData;
  const sectionDirtyRef = useRef<Set<string>>(new Set());
  const sectionTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Item minutes + section minutes + board roster + ★ rotation, in one
  // request. Usually already in flight — the viewer starts it the moment the
  // Minutes Mode button is pressed, so it overlaps this component's own
  // (large) chunk download rather than waiting for it. See ./prefetch.
  useEffect(() => {
    let cancelled = false;
    prefetchMinutesMode(prefix, meeting.id)
      .then((payload) => {
        if (cancelled) return;

        const map: Record<string, ItemMinutesData> = {};
        const votedMap: Record<string, string | null> = {};
        for (const row of payload.itemMinutes) {
          votedMap[row.agendaItemId] = row.votedAt ?? null;
          map[row.agendaItemId] = {
            notes: row.notes ?? "",
            motionText: row.motionText ?? "",
            motionByUserId: row.motionByUserId ?? null,
            secondedByUserId: row.secondedByUserId ?? null,
            votes: row.votes ?? {},
            motionResult: row.motionResult ?? null,
            skipped: row.skipped === true,
          };
        }
        setData(map);
        setVotedAt(votedMap);

        const sectionMap: Record<string, SectionMinutesData> = {};
        const sectionVotedMap: Record<string, string | null> = {};
        for (const row of payload.sectionMinutes) {
          sectionVotedMap[row.sectionId] = row.votedAt ?? null;
          sectionMap[row.sectionId] = {
            notes: row.notes ?? "",
            motionText: row.motionText ?? "",
            motionByUserId: row.motionByUserId ?? null,
            secondedByUserId: row.secondedByUserId ?? null,
            votes: row.votes ?? {},
            motionResult: row.motionResult ?? null,
          };
        }
        setSectionData(sectionMap);
        setSectionVotedAt(sectionVotedMap);

        setMembers(Array.isArray(payload.members) ? payload.members : []);
        setVotesLastMemberId(payload.votesLastMemberId ?? null);
        setStarAssignments(payload.assignments ?? {});
        setSeedFromAgenda(payload.seedFromAgenda === true);
        setMotionsInNotes(payload.motionsInNotes === true);
        setLoaded(true);
      })
      .catch(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [meeting.id, prefix]);

  // Who each untouched motion shows as absent. Walks the whole agenda, not
  // just the section on screen — roll call is usually a section or more back.
  const absences = useMemo(() => {
    const votesOf = (m: Record<string, ItemMinutesData>) =>
      Object.fromEntries(Object.entries(m).map(([id, v]) => [id, v.votes as Record<string, string>]));
    return carriedAbsences(meeting.sections, votesOf(sectionData), votesOf(data));
  }, [meeting.sections, sectionData, data]);

  const saveItem = useCallback(
    async (itemId: string): Promise<boolean> => {
      const payload = dataRef.current[itemId];
      if (!payload) return true;
      try {
        const res = await fetch(`${prefix}/api/meetings/${meeting.id}/item-minutes/${itemId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error("save failed");
        // The server decides votedAt; read it back so the time shows up the
        // moment the first mark lands, without waiting for a reload.
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        setVotedAt((prev) => ({ ...prev, [itemId]: saved?.data?.votedAt ?? null }));
        dirtyRef.current.delete(itemId);
        if (dirtyRef.current.size === 0) {
          setSaveStatus("saved");
          setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 1500);
        }
        return true;
      } catch {
        // The item stays in dirtyRef, so the next flush resends it.
        setSaveStatus("error");
        return false;
      }
    },
    [meeting.id, prefix]
  );

  // A corrected time is its own write, not part of the autosave payload: it
  // must reach the server ALONE so the route can tell a correction apart from
  // an ordinary save and skip the auto-stamp.
  const commitRecordedAt = useCallback(
    async (kind: "item" | "section", id: string, hhmm: string) => {
      const at = timeInputToInstant(hhmm, meeting.date, timeZone);
      if (!at) return;
      const path = kind === "item" ? "item-minutes" : "section-minutes";
      try {
        const res = await fetch(`${prefix}/api/meetings/${meeting.id}/${path}/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ votedAt: at.toISOString() }),
        });
        if (!res.ok) throw new Error("save failed");
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        const next = saved?.data?.votedAt ?? null;
        if (kind === "item") setVotedAt((prev) => ({ ...prev, [id]: next }));
        else setSectionVotedAt((prev) => ({ ...prev, [id]: next }));
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 1500);
      } catch {
        setSaveStatus("error");
      }
    },
    [meeting.id, meeting.date, prefix, timeZone]
  );

  const recordedAtField = useCallback(
    (
      kind: "item" | "section",
      id: string,
      stored: string | null | undefined,
      value: ItemMinutesData
    ): RecordedAtField => ({
      display: formatRecordedAt(stored, meeting.date, timeZone),
      input: toTimeInputValue(stored, timeZone),
      // She has marked something and the server has not answered yet. Only
      // when a stamp is actually coming: off the meeting day nothing will be
      // written, and a failed save must not spin forever.
      pending: isRecordingPending({
        stored,
        hasVotes: hasVoteActivity(value),
        saveFailed: saveStatus === "error",
        meetingDate: meeting.date,
        timeZone,
      }),
      onCommit: (hhmm) => void commitRecordedAt(kind, id, hhmm),
    }),
    [meeting.date, timeZone, saveStatus, commitRecordedAt]
  );

  const scheduleSave = useCallback(
    (itemId: string) => {
      dirtyRef.current.add(itemId);
      setSaveStatus("saving");
      const existing = timersRef.current.get(itemId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        timersRef.current.delete(itemId);
        void saveItem(itemId);
      }, 700);
      timersRef.current.set(itemId, timer);
    },
    [saveItem]
  );

  const updateItem = useCallback(
    (itemId: string, patch: Partial<ItemMinutesData>) => {
      setData((prev) => {
        const current = prev[itemId] ?? EMPTY_ITEM;
        return { ...prev, [itemId]: { ...current, ...patch } };
      });
      scheduleSave(itemId);
    },
    [scheduleSave]
  );

  const saveSection = useCallback(
    async (sectionId: string): Promise<boolean> => {
      const payload = sectionDataRef.current[sectionId];
      if (!payload) return true;
      try {
        const res = await fetch(
          `${prefix}/api/meetings/${meeting.id}/section-minutes/${sectionId}`,
          {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
          }
        );
        if (!res.ok) throw new Error("save failed");
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        setSectionVotedAt((prev) => ({ ...prev, [sectionId]: saved?.data?.votedAt ?? null }));
        sectionDirtyRef.current.delete(sectionId);
        if (dirtyRef.current.size === 0 && sectionDirtyRef.current.size === 0) {
          setSaveStatus("saved");
          setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 1500);
        }
        return true;
      } catch {
        // The section stays in sectionDirtyRef, so the next flush resends it.
        setSaveStatus("error");
        return false;
      }
    },
    [meeting.id, prefix]
  );

  const scheduleSaveSection = useCallback(
    (sectionId: string) => {
      sectionDirtyRef.current.add(sectionId);
      setSaveStatus("saving");
      const existing = sectionTimersRef.current.get(sectionId);
      if (existing) clearTimeout(existing);
      const timer = setTimeout(() => {
        sectionTimersRef.current.delete(sectionId);
        void saveSection(sectionId);
      }, 700);
      sectionTimersRef.current.set(sectionId, timer);
    },
    [saveSection]
  );

  const updateSection = useCallback(
    (sectionId: string, patch: Partial<SectionMinutesData>) => {
      setSectionData((prev) => {
        const current = prev[sectionId] ?? EMPTY_SECTION;
        return { ...prev, [sectionId]: { ...current, ...patch } };
      });
      scheduleSaveSection(sectionId);
    },
    [scheduleSaveSection]
  );

  /**
   * Save one block's patch, and when it changes who is marked Absent, carry
   * that change through the later motions that already hold votes (see
   * propagateAbsence). This is what lets roll call be corrected the day after:
   * every motion already has the rest of the board's votes, so the carry into
   * untouched motions alone would never reach them.
   */
  const recordBlock = useCallback(
    (kind: "item" | "section", id: string, patch: Partial<ItemMinutesData>) => {
      if (kind === "item") updateItem(id, patch);
      else updateSection(id, patch);
      if (patch.votes === undefined) return;

      const itemVotes: Record<string, Record<string, string>> = {};
      for (const [k, v] of Object.entries(dataRef.current)) itemVotes[k] = v.votes;
      const sectionVotes: Record<string, Record<string, string>> = {};
      for (const [k, v] of Object.entries(sectionDataRef.current)) sectionVotes[k] = v.votes;
      const own = kind === "item" ? itemVotes : sectionVotes;
      const before = own[id] ?? {};
      own[id] = patch.votes;

      const fromKey = kind === "item" ? itemStarKey(id) : sectionStarKey(id);
      const memberIds = new Set([...Object.keys(before), ...Object.keys(patch.votes)]);
      for (const memberId of memberIds) {
        const wasAbsent = before[memberId] === "absent";
        const isAbsent = patch.votes[memberId] === "absent";
        if (wasAbsent === isAbsent) continue;
        for (const change of propagateAbsence(meeting.sections, sectionVotes, itemVotes, fromKey, memberId, isAbsent)) {
          const [changeKind, changeId] = change.key.split(":") as ["item" | "section", string];
          (changeKind === "item" ? itemVotes : sectionVotes)[changeId] = change.votes;
          const votes = change.votes as Record<string, Vote>;
          if (changeKind === "item") updateItem(changeId, { votes });
          else updateSection(changeId, { votes });
        }
      }
    },
    [meeting.sections, updateItem, updateSection]
  );

  const flushAll = useCallback(async (): Promise<boolean> => {
    // Run pending debounced timers immediately for both items and sections.
    const dirtyItems = Array.from(dirtyRef.current);
    timersRef.current.forEach((t) => clearTimeout(t));
    timersRef.current.clear();
    const dirtySections = Array.from(sectionDirtyRef.current);
    sectionTimersRef.current.forEach((t) => clearTimeout(t));
    sectionTimersRef.current.clear();
    if (dirtyItems.length === 0 && dirtySections.length === 0) {
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus((s) => (s === "saved" ? "idle" : s)), 1500);
      return true;
    }
    setSaveStatus("saving");
    const results = await Promise.all([
      ...dirtyItems.map((id) => saveItem(id)),
      ...dirtySections.map((id) => saveSection(id)),
    ]);
    return results.every(Boolean);
  }, [saveItem, saveSection]);

  /**
   * Moving section from this column moves the agenda column with it — there is
   * one bound section, not two.
   *
   * `flushAll` is fired and deliberately NOT awaited. The debounce timers in
   * `timersRef` survive a section change either way, so no keystroke is lost
   * by navigating; flushing simply settles the save now, so the status reads
   * "Saved" instead of leaving a write in flight behind a screen the secretary
   * has already left. Awaiting it would put a network round trip between the
   * click and the move.
   */
  const handlePagerNavigate = useCallback(
    (sectionId: string, direction: "prev" | "next") => {
      const body = bodyRef.current;
      if (body && currentSection) panelScrollRef.current.set(currentSection.id, body.scrollTop);
      panelRestoreRef.current =
        direction === "prev" ? (panelScrollRef.current.get(sectionId) ?? null) : null;
      void flushAll();
      onNavigateSection(sectionId, direction);
    },
    [currentSection, flushAll, onNavigateSection]
  );

  useEffect(() => {
    if (!controlRef) return;
    controlRef.current = {
      navigate: handlePagerNavigate,
      scrollToTop: () => bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" }),
    };
    return () => {
      controlRef.current = null;
    };
  }, [controlRef, handlePagerNavigate]);

  // Section changed: start this column at the top of the new section's notes,
  // or back where the secretary left them. Without this the panel kept the
  // outgoing section's scroll offset and opened the new one part-way down.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const restore = panelRestoreRef.current;
    panelRestoreRef.current = null;
    body.scrollTop = restore ?? 0;
  }, [currentSection?.id]);

  // A reload or tab close never unmounts the panel, so the flush below does
  // not run and the debounce timers die with the page. Send what is dirty as
  // keepalive PUTs on pagehide, and clear it so an unmount right after has
  // nothing left to send twice.
  useEffect(() => {
    const onPageHide = () => {
      const send = (path: string, id: string, payload: unknown) => {
        void fetch(`${prefix}/api/meetings/${meeting.id}/${path}/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => {
          // best effort — the page is going away
        });
      };
      timersRef.current.forEach((t) => clearTimeout(t));
      timersRef.current.clear();
      sectionTimersRef.current.forEach((t) => clearTimeout(t));
      sectionTimersRef.current.clear();
      for (const id of dirtyRef.current) {
        const payload = dataRef.current[id];
        if (payload) send("item-minutes", id, payload);
      }
      dirtyRef.current.clear();
      for (const id of sectionDirtyRef.current) {
        const payload = sectionDataRef.current[id];
        if (payload) send("section-minutes", id, payload);
      }
      sectionDirtyRef.current.clear();
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [meeting.id, prefix]);

  // Flush on unmount
  useEffect(() => {
    const dirtySet = dirtyRef.current;
    const timers = timersRef.current;
    const dataSnap = dataRef;
    const sectionDirtySet = sectionDirtyRef.current;
    const sectionTimers = sectionTimersRef.current;
    const sectionDataSnap = sectionDataRef;
    return () => {
      const dirty = Array.from(dirtySet);
      timers.forEach((t) => clearTimeout(t));
      timers.clear();
      const dirtySections = Array.from(sectionDirtySet);
      sectionTimers.forEach((t) => clearTimeout(t));
      sectionTimers.clear();
      // Best-effort fire-and-forget save on close. Not sendBeacon: it can only
      // POST, and these routes take PUT, so every close-time save used to be
      // refused with a 405. A keepalive fetch is the PUT-capable equivalent —
      // it outlives the panel (and the page) the same way.
      const flushOnClose = (url: string, payload: unknown) => {
        void fetch(url, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          keepalive: true,
        }).catch(() => {
          // ignore — best effort
        });
      };
      for (const id of dirty) {
        const payload = dataSnap.current[id];
        if (!payload) continue;
        flushOnClose(`${prefix}/api/meetings/${meeting.id}/item-minutes/${id}`, payload);
      }
      for (const id of dirtySections) {
        const payload = sectionDataSnap.current[id];
        if (!payload) continue;
        flushOnClose(`${prefix}/api/meetings/${meeting.id}/section-minutes/${id}`, payload);
      }
    };
  }, [meeting.id, prefix]);

  const otherSide = dock === "left" ? "right" : "left";

  // The slim bar is centred on the panel's edge, so half of it overlaps INTO
  // the panel's own box on whichever side faces the agenda content. Left
  // uncompensated, that side's clear space before the bar is that much less
  // than the bar-free side, even though both carry the same CSS padding.
  // Adding the overlap back to that one side's padding is what makes the two
  // edges read as the same gap.
  const HANDLE_OVERLAP_REM = SLIM_BAR_PX / 2 / 16;
  const edgePadding = (baseRem: number): CSSProperties => ({
    paddingLeft: dock === "right" ? `${baseRem + HANDLE_OVERLAP_REM}rem` : `${baseRem}rem`,
    paddingRight: dock === "left" ? `${baseRem + HANDLE_OVERLAP_REM}rem` : `${baseRem}rem`,
  });

  const startResize = (e: React.PointerEvent) => {
    isResizing.current = true;
    setDragging(true);
    resizeStartX.current = e.clientX;
    resizeStartWidth.current = panelWidth;
    e.preventDefault();
  };

  return (
    <aside
      ref={panelRef}
      className={`hidden md:flex shrink-0 flex-col relative ${dock === "left" ? "md:order-1" : "md:order-3"}`}
      style={{
        width: `${panelWidth}px`,
        background: "var(--card)",
        borderLeft: "none",
      }}
      aria-label="Minutes Mode"
    >
      {/* Resize bar — always on the edge facing the agenda content. */}
      <MinutesSlimBar
        dock={dock}
        otherSide={otherSide}
        dragging={dragging}
        onToggleDock={onToggleDock}
        onPointerDown={startResize}
      />
      <MinutesListStyleColumn
        section={currentSection}
        loaded={loaded}
        seedFromAgenda={seedFromAgenda}
        motionsInNotes={motionsInNotes}
        members={members}
        votesLastMemberId={votesLastMemberId}
        starAssignments={starAssignments}
        absences={absences}
        sectionData={sectionData}
        itemData={data}
        saveStatus={saveStatus}
        nextSection={nextSection}
        bodyRef={bodyRef}
        edgePadding={edgePadding}
        withCarried={withCarried}
        materializeCarried={materializeCarried}
        recordedAtField={(kind, id, value) =>
          recordedAtField(kind, id, kind === "item" ? votedAt[id] : sectionVotedAt[id], value)
        }
        updateSection={updateSection}
        updateItem={updateItem}
        recordBlock={recordBlock}
        onSave={flushAll}
        onClose={onClose}
        onPagerNavigate={handlePagerNavigate}
        notes={notes}
        sharedPager={sharedPager}
        onActiveItemChange={onActiveItemChange}
        onSectionActiveChange={onSectionActiveChange}
        onItemPicked={onItemPicked}
        onSectionPicked={onSectionPicked}
      />
    </aside>
  );
}
