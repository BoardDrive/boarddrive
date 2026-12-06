"use client";

/**
 * Loading and autosave for the after-meeting minutes editor — shared by both
 * of its drawings.
 *
 * There are two editors on this route: the card stack (`minutes-review-client`,
 * drawn as the List or the Cards layout), which the List / Cards toggle
 * moves between. They differ only in layout. Everything about
 * *persistence* — which endpoints, the per-entity debounce, seeding an
 * untouched item from its agenda description, and the rule that a corrected
 * time goes up alone so the route reads it as a correction — has to be
 * identical, because one person switches between them mid-set — the hook is
 * mounted above both (see `minutes-editor-switch.tsx`), so the rows and any
 * autosave still in flight carry straight across the switch.
 *
 * So the layouts own their JSX and nothing else; this hook owns the data.
 */

import { motionWithQuote, notesWithVersion, type ApplyMode } from "@/lib/minutes-apply";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import type { Vote, MotionResult, BoardMember } from "@/components/motion-vote-grid";
import type { RecordedAtField } from "@/components/recorded-at";
import {
  formatRecordedAt,
  toTimeInputValue,
  timeInputToInstant,
  isRecordingPending,
} from "@/lib/minutes-recorded-time";
import { hasVoteActivity } from "@/lib/minutes-motion";
import { stripHtml } from "@/lib/minutes-motion";
import {
  describeAiGeneration,
  AI_GENERATION_POLL_MS,
  type AiGenerationInfo,
  type AiGenerationView,
} from "@/lib/ai-minutes-generation";
import type { AiMinuteMakerData } from "@/components/ai-minute-maker-output";
import type { MinutesMeeting } from "@/lib/db/queries";
import { notesWritten } from "@/lib/minutes-notes";

/** The per-entity minutes row, as both editors hold it and as the PUT body. */
export interface ItemData {
  notes: string;
  motionText: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
  /**
   * An item only: deliberately left out of the minutes. The rest of the row is
   * kept (un-skipping brings it back); the editors show a skipped item's
   * content as blank and the exports drop it. Sections have no such flag.
   */
  skipped?: boolean;
}

export function emptyItemData(): ItemData {
  return {
    notes: "",
    motionText: "",
    motionByUserId: null,
    secondedByUserId: null,
    votes: {},
    motionResult: null,
  };
}

export function hasRealContent(html: string | null | undefined): boolean {
  if (!html) return false;
  return html.replace(/<[^>]+>/g, "").trim().length > 0;
}

export type SaveState = "idle" | "saving" | "saved" | "error";

/** Debounce before a field's edits go up, in ms. */
const SAVE_DEBOUNCE_MS = 700;

export interface MinutesData {
  loading: boolean;
  error: string | null;
  /** AI Minute Maker output, when a run exists for this meeting. */
  aiNotes: AiMinuteMakerData | null;
  /** True while the background `/ai-notes` fetch has not settled. */
  aiNotesLoading: boolean;
  aiError: string | null;
  /** `code` off a 403 from requireFeature: "plan-locked" | "feature-off". */
  aiErrorCode: string | null;
  /** What the newest AUTO_MINUTES job means for what's on screen — see
   *  describeAiGeneration. Drives the "generating…"/"failed" banners and
   *  whether this hook keeps polling for a run started from this page. */
  aiGenerationView: AiGenerationView;
  /** Re-fetches just the AI notes — call after the generate modal closes so
   *  the newly-queued job's state shows up without a full page reload. */
  refreshAiNotes: () => Promise<void>;
  manualNotes: Record<string, ItemData>;
  sectionData: Record<string, ItemData>;
  boardMembers: BoardMember[];
  /** Who votes last on every motion — pinned to the bottom of each vote list. */
  votesLastMemberId: string | null;
  /** Who votes first on each motion, keyed by sectionStarKey / itemStarKey.
   *  The same rotation the printed motion tracker and Minutes Mode use, so
   *  the vote lists here read in the order the votes were called. */
  starAssignments: Record<string, string>;
  saveStatus: Record<string, SaveState>;
  sectionSaveStatus: Record<string, SaveState>;
  updateItem: (itemId: string, fields: Partial<ItemData>) => void;
  updateSection: (sectionId: string, fields: Partial<ItemData>) => void;
  /**
   * Send every edit still inside its autosave debounce now, and resolve when
   * they have landed. For anything that reads the rows server-side straight
   * after — Finalize builds its document from them.
   */
  /** Send every edit still waiting. Resolves `false` if any of them failed (they stay queued). */
  flushPending: () => Promise<boolean>;
  /**
   * Put an AI motion quote into an item's or a section's Motion field — in
   * place of what the field shows, or after it. "Shows" includes the agenda's
   * proposed motion, which the field displays until something is typed.
   */
  applyMotionQuote: (
    target: { agendaItemId?: string; sectionId?: string },
    text: string,
    mode: ApplyMode,
  ) => void;
  /** Put an AI version into a section's notes (items go through the AI
   *  drawer's own apply, which reads the same notes). */
  applySectionNotes: (sectionId: string, text: string, mode: ApplyMode) => void;
  recordedAtField: (
    kind: "item" | "section",
    id: string,
    value: ItemData,
    status: SaveState,
  ) => RecordedAtField;
}

type ItemMinutesRow = {
  agendaItemId: string;
  notes: string;
  motionText: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: string | null;
  votedAt: string | null;
  skipped?: boolean;
};

type SectionMinutesRow = {
  sectionId: string;
  notes: string | null;
  motionText: string | null;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: string | null;
  votedAt: string | null;
};

function seedItemNotes(meeting: MinutesMeeting): Record<string, ItemData> {
  const indexed: Record<string, ItemData> = {};
  for (const section of meeting.sections) {
    for (const item of section.items) {
      indexed[item.id] = {
        ...emptyItemData(),
        notes: hasRealContent(item.description) ? item.description : "",
      };
    }
  }
  return indexed;
}

function seedSectionNotes(meeting: MinutesMeeting): Record<string, ItemData> {
  const sectionIndexed: Record<string, ItemData> = {};
  for (const section of meeting.sections) {
    // The agenda's proposed motion is NOT seeded into motionText, same as an
    // item's: every motion field shows it as a fallback until something is
    // typed. Seeding it here wrote it to section_minutes on the section's
    // next save of anything, notes included, after which it counted as typed
    // text.
    sectionIndexed[section.id] = {
      ...emptyItemData(),
      notes: hasRealContent(section.description) ? section.description ?? "" : "",
    };
  }
  return sectionIndexed;
}

/** `loaded`, except where an entity in `edited` keeps its value from `current`. */
function keepEdited(
  loaded: Record<string, ItemData>,
  current: Record<string, ItemData>,
  edited: ReadonlySet<string>,
): Record<string, ItemData> {
  const next = { ...loaded };
  for (const id of edited) {
    if (current[id]) next[id] = current[id];
  }
  return next;
}

function applyItemMinutesRows(
  seeded: Record<string, ItemData>,
  rows: ItemMinutesRow[],
): { notes: Record<string, ItemData>; votedAt: Record<string, string | null> } {
  const indexed = { ...seeded };
  const votedIndexed: Record<string, string | null> = {};
  for (const row of rows) {
    votedIndexed[row.agendaItemId] = row.votedAt ?? null;
    const base = indexed[row.agendaItemId] ?? emptyItemData();
    indexed[row.agendaItemId] = {
      notes: notesWritten(row.notes) ? row.notes : base.notes,
      motionText: row.motionText ?? "",
      motionByUserId: row.motionByUserId ?? null,
      secondedByUserId: row.secondedByUserId ?? null,
      votes: (row.votes as Record<string, Vote>) ?? {},
      motionResult: (row.motionResult as MotionResult | null) ?? null,
      skipped: row.skipped === true,
    };
  }
  return { notes: indexed, votedAt: votedIndexed };
}

function applySectionMinutesRows(
  seeded: Record<string, ItemData>,
  rows: SectionMinutesRow[],
): { notes: Record<string, ItemData>; votedAt: Record<string, string | null> } {
  const sectionIndexed = { ...seeded };
  const sectionVotedIndexed: Record<string, string | null> = {};
  for (const row of rows) {
    sectionVotedIndexed[row.sectionId] = row.votedAt ?? null;
    const base = sectionIndexed[row.sectionId] ?? emptyItemData();
    sectionIndexed[row.sectionId] = {
      notes: notesWritten(row.notes) ? row.notes ?? "" : base.notes,
      motionText: row.motionText?.trim() ? row.motionText : base.motionText,
      motionByUserId: row.motionByUserId ?? null,
      secondedByUserId: row.secondedByUserId ?? null,
      votes: (row.votes as Record<string, Vote>) ?? {},
      motionResult: (row.motionResult as MotionResult | null) ?? null,
    };
  }
  return { notes: sectionIndexed, votedAt: sectionVotedIndexed };
}

export function useMinutesData({
  meeting,
  prefix,
  timeZone,
}: {
  meeting: MinutesMeeting;
  prefix: string;
  timeZone: string;
}): MinutesData {
  const [aiNotes, setAiNotes] = useState<AiMinuteMakerData | null>(null);
  const [aiNotesLoading, setAiNotesLoading] = useState(true);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiErrorCode, setAiErrorCode] = useState<string | null>(null);
  const [generation, setGeneration] = useState<AiGenerationInfo | null>(null);
  const [manualNotes, setManualNotes] = useState<Record<string, ItemData>>({});
  // When the board acted, keyed by item / section id. Kept apart from ItemData
  // because that object is the PUT body — votedAt is the server's to set.
  const [votedAt, setVotedAt] = useState<Record<string, string | null>>({});
  const [sectionVotedAt, setSectionVotedAt] = useState<Record<string, string | null>>({});
  const [sectionData, setSectionData] = useState<Record<string, ItemData>>({});
  const [boardMembers, setBoardMembers] = useState<BoardMember[]>([]);
  // The motion tracker's calling order: who votes last, and who votes first
  // on each motion (keyed "section:<id>" / "item:<id>", see motion-star.ts).
  const [votesLastMemberId, setVotesLastMemberId] = useState<string | null>(null);
  const [starAssignments, setStarAssignments] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<Record<string, SaveState>>({});
  const [sectionSaveStatus, setSectionSaveStatus] = useState<Record<string, SaveState>>({});
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const sectionSaveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // Shared by the initial load and every later refresh (the poll below, and
  // the generate modal's onClose) — one place that knows the response shape.
  const fetchAiNotes = useCallback(async () => {
    const res = await fetch(`${prefix}/api/meetings/${meeting.id}/ai-notes`, { cache: "no-store" });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      return { notes: body as AiMinuteMakerData, error: null, errorCode: null, generation: body.generation ?? null };
    }
    return {
      notes: null,
      error: body.error ?? "AI Minutes are not available for this meeting.",
      errorCode: typeof body.code === "string" ? body.code : null,
      generation: (body.generation as AiGenerationInfo | null) ?? null,
    };
  }, [meeting.id, prefix]);

  const refreshAiNotes = useCallback(async () => {
    const result = await fetchAiNotes().catch(() => null);
    if (!result) return;
    setAiNotes(result.notes);
    setAiError(result.error);
    setAiErrorCode(result.errorCode);
    setGeneration(result.generation);
    setAiNotesLoading(false);
  }, [fetchAiNotes]);

  // Priority bootstrap (first two deck entities + board) unblocks first paint;
  // full item/section minutes and AI notes hydrate in the background.
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const bootRes = await fetch(
          `${prefix}/api/meetings/${meeting.id}/minutes-bootstrap`,
          { cache: "no-store" },
        );
        if (!bootRes.ok) throw new Error("Could not load minutes");
        const boot = await bootRes.json();
        if (cancelled) return;

        const itemSeed = seedItemNotes(meeting);
        const sectionSeed = seedSectionNotes(meeting);
        const primedItems = applyItemMinutesRows(
          itemSeed,
          (boot.itemMinutes as ItemMinutesRow[]) ?? [],
        );
        const primedSections = applySectionMinutesRows(
          sectionSeed,
          (boot.sectionMinutes as SectionMinutesRow[]) ?? [],
        );
        // This also runs again when the page re-renders from the server (a
        // district setting changed — see MinutesEditorSwitch). Anything edited
        // on this page keeps what is on screen: its save may still be waiting,
        // or in flight and not yet in what was just read.
        setManualNotes((prev) => keepEdited(primedItems.notes, prev, editedItems.current));
        setVotedAt(primedItems.votedAt);
        setSectionData((prev) => keepEdited(primedSections.notes, prev, editedSections.current));
        setSectionVotedAt(primedSections.votedAt);
        setBoardMembers((boot.members as BoardMember[]) ?? []);
        setVotesLastMemberId((boot.votesLastMemberId as string | null) ?? null);
        setStarAssignments((boot.assignments as Record<string, string>) ?? {});
        setLoading(false);

        // Background: full minutes rows + AI notes. Do not flip loading back on.
        void (async () => {
          try {
            const [manualRes, sectionMinutesRes, aiResult] = await Promise.all([
              fetch(`${prefix}/api/meetings/${meeting.id}/item-minutes`, { cache: "no-store" }),
              fetch(`${prefix}/api/meetings/${meeting.id}/section-minutes`, { cache: "no-store" }),
              fetchAiNotes(),
            ]);
            if (cancelled) return;

            const [manualData, sectionMinutesData] = await Promise.all([
              manualRes.json().catch(() => ({ data: [] })),
              sectionMinutesRes.ok
                ? sectionMinutesRes.json().catch(() => ({ data: [] }))
                : { data: [] },
            ]);
            if (cancelled) return;

            const fullItems = applyItemMinutesRows(
              seedItemNotes(meeting),
              (manualData.data as ItemMinutesRow[]) ?? [],
            );
            const fullSections = applySectionMinutesRows(
              seedSectionNotes(meeting),
              (sectionMinutesData.data as SectionMinutesRow[]) ?? [],
            );
            // Do not clobber an entity the secretary has already started
            // editing between bootstrap and this background fill.
            setManualNotes((prev) => keepEdited(fullItems.notes, prev, editedItems.current));
            setVotedAt(fullItems.votedAt);
            setSectionData((prev) => keepEdited(fullSections.notes, prev, editedSections.current));
            setSectionVotedAt(fullSections.votedAt);

            setAiNotes(aiResult.notes);
            setAiError(aiResult.error);
            setAiErrorCode(aiResult.errorCode);
            setGeneration(aiResult.generation);
          } catch {
            // Priority paint already succeeded; leave seeded/bootstrap state.
          } finally {
            if (!cancelled) setAiNotesLoading(false);
          }
        })();
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
          setAiNotesLoading(false);
        }
      }
    };
    load();
    return () => {
      cancelled = true;
    };
  }, [meeting, prefix, fetchAiNotes]);

  // Drop pending debounces on unmount. Without this, navigating away inside
  // the debounce window fires a setState on an unmounted tree.
  useEffect(() => {
    const itemTimers = saveTimers.current;
    const sectionTimers = sectionSaveTimers.current;
    return () => {
      for (const t of Object.values(itemTimers)) clearTimeout(t);
      for (const t of Object.values(sectionTimers)) clearTimeout(t);
    };
  }, []);

  // What is waiting to go up, per entity. The edits accumulate here rather
  // than in the timer's closure so that two fields of the same item touched
  // inside one debounce window both reach the server — the later call clears
  // the earlier timer, and with the payload held in the closure the first
  // field's edit went with it.
  const pendingItemFields = useRef<Record<string, Partial<ItemData>>>({});
  const pendingSectionFields = useRef<Record<string, Partial<ItemData>>>({});
  // Every entity edited on this page. A reload keeps their on-screen values
  // (keepEdited): a save that has left the timer but not yet landed is in
  // neither of the maps above, and the read can beat it to the database.
  const editedItems = useRef(new Set<string>());
  const editedSections = useRef(new Set<string>());

  const putItem = useCallback(
    async (itemId: string): Promise<boolean> => {
      const fields = pendingItemFields.current[itemId];
      if (!fields) return true;
      delete pendingItemFields.current[itemId];
      try {
        const res = await fetch(`${prefix}/api/meetings/${meeting.id}/item-minutes/${itemId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(fields),
        });
        if (!res.ok) throw new Error("Save failed");
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        setVotedAt((prev) => ({ ...prev, [itemId]: saved?.data?.votedAt ?? null }));
        setSaveStatus((prev) => ({ ...prev, [itemId]: "saved" }));
        setTimeout(() => setSaveStatus((prev) => ({ ...prev, [itemId]: "idle" })), 2000);
        return true;
      } catch {
        // Put the edits back: they left the queue before the request did, so
        // without this a second click on Save would find nothing to send and
        // report success. Anything typed since wins over what failed.
        pendingItemFields.current[itemId] = { ...fields, ...(pendingItemFields.current[itemId] ?? {}) };
        setSaveStatus((prev) => ({ ...prev, [itemId]: "error" }));
        return false;
      }
    },
    [meeting.id, prefix],
  );

  // Debounced per-item save.
  const save = useCallback(
    (itemId: string, fields: Partial<ItemData>) => {
      editedItems.current.add(itemId);
      pendingItemFields.current[itemId] = {
        ...(pendingItemFields.current[itemId] ?? {}),
        ...fields,
      };
      setSaveStatus((prev) => ({ ...prev, [itemId]: "saving" }));
      clearTimeout(saveTimers.current[itemId]);
      saveTimers.current[itemId] = setTimeout(() => {
        delete saveTimers.current[itemId];
        void putItem(itemId);
      }, SAVE_DEBOUNCE_MS);
    },
    [putItem],
  );

  // A corrected time goes up alone so the route reads it as a correction and
  // leaves the auto-stamp out of it.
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
        if (!res.ok) throw new Error("Save failed");
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        const next = saved?.data?.votedAt ?? null;
        if (kind === "item") setVotedAt((prev) => ({ ...prev, [id]: next }));
        else setSectionVotedAt((prev) => ({ ...prev, [id]: next }));
      } catch {
        /* the grid keeps showing the stored time; the next save retries */
      }
    },
    [meeting.id, meeting.date, prefix, timeZone],
  );

  const recordedAtField = useCallback(
    (
      kind: "item" | "section",
      id: string,
      value: ItemData,
      status: SaveState,
    ): RecordedAtField => {
      const stored = kind === "item" ? votedAt[id] : sectionVotedAt[id];
      return {
        display: formatRecordedAt(stored, meeting.date, timeZone),
        input: toTimeInputValue(stored, timeZone),
        // Same rule as Minutes Mode. Reviewing the morning after, nothing will
        // be stamped, so nothing spins — the footer just stays empty.
        pending: isRecordingPending({
          stored,
          hasVotes: hasVoteActivity(value),
          saveFailed: status === "error",
          meetingDate: meeting.date,
          timeZone,
        }),
        onCommit: (hhmm) => void commitRecordedAt(kind, id, hhmm),
      };
    },
    [meeting.date, timeZone, commitRecordedAt, votedAt, sectionVotedAt],
  );

  const updateItem = useCallback(
    (itemId: string, fields: Partial<ItemData>) => {
      setManualNotes((prev) => ({
        ...prev,
        [itemId]: { ...(prev[itemId] ?? emptyItemData()), ...fields },
      }));
      save(itemId, fields);
    },
    [save],
  );

  const putSection = useCallback(
    async (sectionId: string): Promise<boolean> => {
      const fields = pendingSectionFields.current[sectionId];
      if (!fields) return true;
      delete pendingSectionFields.current[sectionId];
      try {
        const res = await fetch(`${prefix}/api/meetings/${meeting.id}/section-minutes/${sectionId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(fields),
        });
        if (!res.ok) throw new Error("Save failed");
        const saved = (await res.json().catch(() => null)) as { data?: { votedAt?: string | null } } | null;
        setSectionVotedAt((prev) => ({ ...prev, [sectionId]: saved?.data?.votedAt ?? null }));
        setSectionSaveStatus((prev) => ({ ...prev, [sectionId]: "saved" }));
        setTimeout(() => setSectionSaveStatus((prev) => ({ ...prev, [sectionId]: "idle" })), 2000);
        return true;
      } catch {
        pendingSectionFields.current[sectionId] = { ...fields, ...(pendingSectionFields.current[sectionId] ?? {}) };
        setSectionSaveStatus((prev) => ({ ...prev, [sectionId]: "error" }));
        return false;
      }
    },
    [meeting.id, prefix],
  );

  const saveSection = useCallback(
    (sectionId: string, fields: Partial<ItemData>) => {
      editedSections.current.add(sectionId);
      pendingSectionFields.current[sectionId] = {
        ...(pendingSectionFields.current[sectionId] ?? {}),
        ...fields,
      };
      setSectionSaveStatus((prev) => ({ ...prev, [sectionId]: "saving" }));
      clearTimeout(sectionSaveTimers.current[sectionId]);
      sectionSaveTimers.current[sectionId] = setTimeout(() => {
        delete sectionSaveTimers.current[sectionId];
        void putSection(sectionId);
      }, SAVE_DEBOUNCE_MS);
    },
    [putSection],
  );

  const updateSection = useCallback(
    (sectionId: string, fields: Partial<ItemData>) => {
      setSectionData((prev) => ({
        ...prev,
        [sectionId]: { ...(prev[sectionId] ?? emptyItemData()), ...fields },
      }));
      saveSection(sectionId, fields);
    },
    [saveSection],
  );

  const flushPending = useCallback(async () => {
    for (const [id, timer] of Object.entries(saveTimers.current)) {
      clearTimeout(timer);
      delete saveTimers.current[id];
    }
    for (const [id, timer] of Object.entries(sectionSaveTimers.current)) {
      clearTimeout(timer);
      delete sectionSaveTimers.current[id];
    }
    const results = await Promise.all([
      ...Object.keys(pendingItemFields.current).map((id) => putItem(id)),
      ...Object.keys(pendingSectionFields.current).map((id) => putSection(id)),
    ]);
    return results.every(Boolean);
  }, [putItem, putSection]);

  // A reload or tab close inside the debounce window. Neither unmounts the
  // tree, so the timers above would simply die with the page and take the
  // last edit with them. Send what is waiting as keepalive PUTs, which
  // outlive the page (as the finalized editor and Minutes Mode do).
  useEffect(() => {
    const onPageHide = () => {
      const send = (path: string, id: string, fields: Partial<ItemData>) => {
        void fetch(`${prefix}/api/meetings/${meeting.id}/${path}/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(fields),
          keepalive: true,
        }).catch(() => {
          // best effort — the page is going away
        });
      };
      for (const [id, timer] of Object.entries(saveTimers.current)) {
        clearTimeout(timer);
        delete saveTimers.current[id];
      }
      for (const [id, timer] of Object.entries(sectionSaveTimers.current)) {
        clearTimeout(timer);
        delete sectionSaveTimers.current[id];
      }
      for (const [id, fields] of Object.entries(pendingItemFields.current)) {
        delete pendingItemFields.current[id];
        send("item-minutes", id, fields);
      }
      for (const [id, fields] of Object.entries(pendingSectionFields.current)) {
        delete pendingSectionFields.current[id];
        send("section-minutes", id, fields);
      }
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [meeting.id, prefix]);

  const applyMotionQuote = useCallback(
    (target: { agendaItemId?: string; sectionId?: string }, text: string, mode: ApplyMode) => {
      if (target.agendaItemId) {
        const id = target.agendaItemId;
        const item = meeting.sections.flatMap((sec) => sec.items).find((i) => i.id === id);
        const shown = manualNotes[id]?.motionText || item?.recommendedAction || "";
        updateItem(id, { motionText: motionWithQuote(shown, text, mode) });
      } else if (target.sectionId) {
        const id = target.sectionId;
        const section = meeting.sections.find((sec) => sec.id === id);
        const shown = sectionData[id]?.motionText || stripHtml(section?.motion ?? "");
        updateSection(id, { motionText: motionWithQuote(shown, text, mode) });
      }
    },
    [meeting.sections, manualNotes, sectionData, updateItem, updateSection],
  );

  const applySectionNotes = useCallback(
    (sectionId: string, text: string, mode: ApplyMode) =>
      updateSection(sectionId, { notes: notesWithVersion(sectionData[sectionId]?.notes ?? "", text, mode) }),
    [sectionData, updateSection],
  );

  // What the newest AUTO_MINUTES job means for what's on screen. A run
  // started from this page (or resumed from an in-flight one) returns
  // immediately and finishes minutes later, out of band, so this is what
  // decides whether to keep polling for it.
  const aiGenerationView = useMemo(
    () => describeAiGeneration(generation, aiNotes?.jobId ?? null),
    [generation, aiNotes?.jobId],
  );

  const refreshRef = useRef(refreshAiNotes);
  refreshRef.current = refreshAiNotes;
  // While a run is in flight, poll only its status (one job row) — that is
  // what moves the step and counts under the loader. The full minutes are
  // fetched once, when the run stops being PENDING/PROCESSING.
  useEffect(() => {
    if (!aiGenerationView.shouldPoll) return;
    let cancelled = false;
    const tick = async () => {
      try {
        const res = await fetch(`${prefix}/api/meetings/${meeting.id}/ai-notes?status=1`, {
          cache: "no-store",
        });
        if (cancelled || !res.ok) return;
        const body = (await res.json().catch(() => null)) as { generation?: AiGenerationInfo | null } | null;
        if (cancelled) return;
        const next = body?.generation ?? null;
        if (next && (next.status === "PENDING" || next.status === "PROCESSING")) {
          setGeneration(next);
        } else {
          void refreshRef.current();
        }
      } catch {
        // A missed tick is picked up by the next one.
      }
    };
    const timer = setInterval(() => void tick(), AI_GENERATION_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [aiGenerationView.shouldPoll, prefix, meeting.id]);

  // While a newer run is working, hide the previous one. Showing it beside a
  // spinner read as "these are the minutes", when they are about to be
  // replaced — so a re-run now looks exactly like a first run: an empty
  // drawer and the "Generating AI minutes" tile above the sheet. The view
  // itself is still computed from the real notes above, so polling continues
  // and the new run appears the moment it completes. A re-run that FAILS
  // resolves to "failed", not "regenerating", so the previous minutes come
  // back rather than leaving the drawer empty.
  const hidePrevious = aiGenerationView.state === "regenerating";

  return {
    loading,
    error,
    votesLastMemberId,
    starAssignments,
    aiNotes: hidePrevious ? null : aiNotes,
    aiNotesLoading,
    // The banner renders only alongside an aiError, as on a first run.
    aiError: hidePrevious ? "A new AI Minutes run is in progress." : aiError,
    aiErrorCode: hidePrevious ? "no-generation" : aiErrorCode,
    aiGenerationView,
    refreshAiNotes,
    manualNotes,
    sectionData,
    boardMembers,
    saveStatus,
    sectionSaveStatus,
    updateItem,
    updateSection,
    flushPending,
    applyMotionQuote,
    applySectionNotes,
    recordedAtField,
  };
}
