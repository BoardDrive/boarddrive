"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import dynamic from "next/dynamic";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertCircle, Check, ChevronDown, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";
import EditorHeader from "@/components/editor-header";
import MeetingDateTile from "@/components/meeting-date-tile";
import GenerateNarrativeModal from "@/components/generate-narrative-modal";
import AiGenerationBanner from "./ai-generation-banner";
import type { BoardMember } from "@/components/motion-vote-grid";
import type { RecordedAtField } from "@/components/recorded-at";
import { splitTitle } from "@/lib/agenda-titles";
import {
  emptyItemData,
  hasRealContent,
  type ItemData,
  type MinutesData,
  type SaveState,
} from "./use-minutes-data";
import { aiBlockLabels, buildAiBindings } from "./ai-minutes-bindings";
import { ItemMinutesFields, SectionMinutesFields, sectionOffersAdd, sectionShowsMotion } from "./minutes-entry-fields";
import MinutesCardDeck, { type CardEntry } from "./minutes-card-deck";
import { MinutesSpeakersProvider } from "@/lib/minutes-speakers-context";
import { AiTourSample } from "@/components/ai-minute-maker-output";
import MinutesEditorToggle from "./minutes-editor-toggle";
import GoogleDriveIcon from "@/components/google-drive-icon";
import MinutesStepper, { pressStep3, pressStep3Alt } from "./minutes-stepper";
import { DownloadSplitButton, useMinutesDownloads } from "./minutes-export";
import MinutesSaveButton from "@/components/minutes-save-button";
import {
  SKIPPED_TILE_BACKGROUND,
  SkipItemButton,
  SkippedItemMessage,
} from "@/components/minutes-skip";
import {
  MinutesGoogleDocSheet,
  MinutesGoogleExportButton,
  MinutesGoogleDocDownloads,
} from "./minutes-google-doc";
import { MinutesFinalizeButton, type MinutesFinish } from "./minutes-finalize-button";
import type { MinutesGoogleDocExport } from "@/lib/minutes/google-doc-export";
import type { MinutesGoogleDocTargets } from "@/lib/minutes/google-doc-target";
import type { MinutesEditorView } from "@/lib/minutes-editor-view";
import type { MinutesReviewState } from "./use-minutes-review";
import type { MinutesMeeting, MinutesItem } from "@/lib/db/queries";
import type { Section } from "@/lib/types";
import { useProEnabledFor } from "@/lib/public-config";

/* Client-only: it seeds its open state from sessionStorage, which needs no
 * server markup to disagree with. */
const MinutesDrawers = dynamic(() => import("./minutes-drawers"), { ssr: false });


// ---------------------------------------------------------------------------
// Types (mirror EE server types; defined here to avoid importing server-only
// modules in a client component). Same shapes the old comparison modal used.
// ---------------------------------------------------------------------------


function SaveIndicator({ status }: { status: SaveState }) {
  if (status === "idle") return null;
  if (status === "saving")
    return (
      <span className="flex items-center gap-1 text-xs text-text-muted">
        <Loader2 className="size-3 animate-spin" /> Saving…
      </span>
    );
  if (status === "saved")
    return (
      <span className="flex items-center gap-1 text-xs text-success">
        <Check className="size-3" /> Saved
      </span>
    );
  return (
    <span className="flex items-center gap-1 text-xs text-danger">
      <AlertCircle className="size-3" /> Save failed
    </span>
  );
}

// ---------------------------------------------------------------------------
// Editable minutes cards — single column, same fields and autosave as before
// ---------------------------------------------------------------------------

/** Same rgba as the agenda quick view / Draft Minutes outline tree. */
const TREE_LINE = "rgba(0,32,69,0.12)";

const STUCK_SHADOW = "shadow-[0_4px_10px_-2px_rgba(0,0,0,0.12)]";

/** True while a `position: sticky` element is frozen at its `top` offset. */
function useStickyStuck(ref: React.RefObject<HTMLElement | null>) {
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const stickyTop = parseFloat(getComputedStyle(el).top) || 0;
      setStuck(el.getBoundingClientRect().top <= stickyTop + 0.5);
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref]);
  return stuck;
}

/** Same type as the section title, for a label sitting on its tint. */
function SectionFieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="block shrink-0 text-[1rem] font-normal text-foreground">{children}</span>;
}

function ItemMinutesCard({
  item,
  label,
  entityKey,
  manual,
  boardMembers,
  votesLastMemberId,
  motionsInNotes,
  saveStatus,
  flash,
  active,
  recordedAt,
  onUpdate,
  onFieldFocus,
}: {
  item: MinutesItem;
  /** The agenda item's own title ("A. Roll Call"). */
  label: string;
  entityKey: string;
  manual: ItemData;
  boardMembers: BoardMember[];
  /** Who votes last on every motion; pinned to the bottom of the grid. */
  votesLastMemberId: string | null;
  /** Committee meeting: no motion or roll-call fields; the notes carry them. */
  motionsInNotes: boolean;
  saveStatus: SaveState;
  flash: boolean;
  /** The page's current item (activeKey) — the one the AI column highlights. */
  active: boolean;
  recordedAt: RecordedAtField | null;
  onUpdate: (fields: Partial<ItemData>) => void;
  /** Click selects this tile for the AI Minutes column (forms layout). */
  onFieldFocus: () => void;
}) {
  // Same freeze cue as the section band: stick under it, shadow while frozen,
  // page-colored strip in the top corner wedges.
  const titleRef = useRef<HTMLDivElement>(null);
  const stuck = useStickyStuck(titleRef);

  return (
    // Built like the item editor's "Public content" block: a soft grey tile
    // with no border, the title set above the fields in the same muted
    // heading, and white fields inside. The notes field is its own bordered
    // box with the text tools as its header; roll call / motion + votes sit
    // together in a second white box below it.
    //
    // The current item turns the TILE light blue while the fields stay white —
    // so the item you're in stands out without tinting the page you are
    // writing on. Light blue means "current item" in both columns; section
    // tiles are grey. "Current" is the page's activeKey, the same item the AI
    // column highlights, so it holds after the cursor leaves the fields.
    //
    // Hung off the section's tree line (see the list wrapper): a stub from
    // the vertical bar into this title, same geometry as the Agenda outline.
    // Click (not scroll or focus) sets the AI column to this entry.
    <div
      data-entity={entityKey}
      className={cn(
        // Clear the sticky section band (+ gap + mobile nav). Item titles stick
        // under that band with a 0.5rem gutter so the two frozen bars don't
        // fuse; a jumped-to item lands with its title visible below it.
        "relative scroll-mt-[calc(3.5rem+var(--editor-header-h,0px)+3.75rem+0.5rem)] rounded-lg transition-[background-color,box-shadow] duration-300 md:scroll-mt-[calc(var(--editor-header-h,0px)+3.75rem+0.5rem)]",
        !manual.skipped && (active ? "bg-primary-100" : "bg-[var(--surface-container-low)]"),
        flash && "ring-2 ring-primary-500",
      )}
      // A skipped item wears the private pink, the same as its Cards tile.
      style={manual.skipped ? { background: SKIPPED_TILE_BACKGROUND } : undefined}
      onClick={onFieldFocus}
    >
      {/* Horizontal stub across the gap to the tile's left edge — not into it. */}
      <span
        className="absolute -left-3 top-6 h-[1.5px] w-3 -translate-y-1/2"
        style={{ background: TREE_LINE }}
        aria-hidden="true"
      />
      <div
        ref={titleRef}
        className={cn(
          // Under the section band (z-10); z-[9] so a section always wins if
          // the two ever overlap.
          "sticky z-[9] transition-shadow duration-200",
          // Under the section band (≈ py-3.5 + size-8 badge ≈ 3.75rem) plus a
          // 0.5rem gutter — same as the list's pt-2 under the section tile —
          // so the two sticky bars stay separated when both are frozen.
          "top-[calc(3.5rem+var(--editor-header-h,0px)+3.75rem+0.5rem)] md:top-[calc(var(--editor-header-h,0px)+3.75rem+0.5rem)]",
          // isolate: page backplate behind the chip; shadow on the chip so it
          // stays visible over that fill (same as the section band).
          stuck && "isolate rounded-lg",
        )}
      >
        {/* Page fill while frozen: covers the 0.5rem gutter under the section
            band (-top-2) and the title's own top corner wedges. */}
        {stuck && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 -top-2 h-5 bg-[var(--surface)]"
          />
        )}
        <div
          className={cn(
            // Equal top/bottom padding (pt-3 pb-3) — asymmetric pt/pb made the
            // skip button look bottom-heavy in the sticky title bar.
            "relative flex min-h-12 items-center justify-between gap-2 px-4 pt-3 pb-3",
            // Fill only while frozen — at rest the title stays transparent so
            // the tile's own rounded-lg corners show through (an always-on
            // fill squared them off).
            stuck &&
              !manual.skipped &&
              (active ? "bg-primary-100" : "bg-[var(--surface-container-low)]"),
            stuck && cn("rounded-lg", STUCK_SHADOW),
          )}
          style={stuck && manual.skipped ? { background: SKIPPED_TILE_BACKGROUND } : undefined}
        >
          {/* Same type as the Cards deck item title. */}
          <h3 className="min-w-0 flex-1 truncate text-[1rem] font-normal leading-none text-foreground">{label}</h3>
          <SaveIndicator status={saveStatus} />
          <SkipItemButton
            skipped={manual.skipped === true}
            itemTitle={label}
            onToggle={() => onUpdate({ skipped: !manual.skipped })}
          />
        </div>
      </div>

      <div className="space-y-3 px-4 pb-4">
        {manual.skipped ? (
          <SkippedItemMessage />
        ) : (
          <ItemMinutesFields
            item={item}
            manual={manual}
            boardMembers={boardMembers}
            votesLastMemberId={votesLastMemberId}
            motionsInNotes={motionsInNotes}
            recordedAt={recordedAt}
            onUpdate={onUpdate}
          />
        )}
      </div>
    </div>
  );
}

function SectionMinutesCard({
  section,
  manual,
  boardMembers,
  votesLastMemberId,
  motionsInNotes,
  flash,
  recordedAt,
  sectionNumber,
  sectionName,
  saveStatus,
  onUpdate,
  onFieldFocus,
}: {
  section: Pick<Section, "motion" | "description" | "hasAgendaMotion">;
  manual: ItemData;
  boardMembers: BoardMember[];
  /** Who votes last on every motion; pinned to the bottom of the grid. */
  votesLastMemberId: string | null;
  /** Committee meeting: no motion or roll-call fields; the notes carry them. */
  motionsInNotes: boolean;
  flash: boolean;
  recordedAt: RecordedAtField | null;
  /** "3" — empty for an unnumbered section. */
  sectionNumber: string;
  sectionName: string;
  saveStatus: SaveState;
  onUpdate: (fields: Partial<ItemData>) => void;
  onFieldFocus: () => void;
}) {
  // Decided once, when the card mounts (the list renders only after the rows
  // load). Only notes the secretary wrote count: useMinutesData pre-fills an
  // untouched field with the agenda description, which is not minutes and
  // would open nearly every section. Empty notes start folded — including on
  // sections with no items — so a barren band is the default, not an empty
  // editor.
  const [notesOpen, setNotesOpen] = useState(
    () => hasRealContent(manual.notes) && manual.notes !== (section.description ?? ""),
  );
  // A jump to this section (resume link, AI review "show me") is a request to
  // look at it — open the notes rather than land on a folded line. Adjusted
  // during render on the flash's rising edge, not in an effect.
  const [sawFlash, setSawFlash] = useState(flash);
  if (flash !== sawFlash) {
    setSawFlash(flash);
    if (flash) setNotesOpen(true);
  }
  const showMotion = sectionShowsMotion(section, manual, motionsInNotes);

  // The panel under the band holds the open notes and/or the section's own
  // motion — or, with no motion on the agenda, "Add section motion".
  const showPanel = notesOpen || showMotion || sectionOffersAdd(section, manual, motionsInNotes);

  // Shadow only while the band is frozen at its sticky offset — that is when
  // content is scrolling under it and needs a cue that the band sits above.
  const bandRef = useRef<HTMLDivElement>(null);
  const stuck = useStickyStuck(bandRef);

  return (
    <>
      {/* The section band — the part that freezes while the section's items
          scroll under it. Its grey is what tells a section from the item
          tiles; the section's own fields continue it just below in the same
          grey, so the two read as one tile. Rounded on all four corners: with
          a panel below, its bottom ones sit on that same-coloured panel and
          vanish; frozen, or with the notes folded away, it is a whole tile.

          The Section notes toggle sits at the band's far right, so folding
          the notes away leaves nothing but the band. */}
      <div
        ref={bandRef}
        className={cn(
          "relative sticky top-[calc(3.5rem+var(--editor-header-h,0px))] z-10 !mb-0 rounded-lg md:top-[var(--editor-header-h,0px)]",
          // isolate: page backplate for top wedges stays behind the warm chip;
          // shadow lives on the chip so it still shows above scrolling content.
          stuck && "isolate",
        )}
        onClick={onFieldFocus}
      >
        {/* Paint order while frozen: (1) page fill across the top (corner
            wedges), (2) warm rounded band on top — with its own shadow.
            No fill under the band: content (and item titles) must stay
            visible while scrolling through the gutter; a stuck item title
            paints its own page strip into that gap. */}
        {stuck && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-[var(--surface)]"
          />
        )}
        <div
          className={cn(
            "relative flex min-h-12 items-center gap-3 rounded-lg bg-[var(--surface-warm)] py-3.5 pl-3 pr-3 transition-shadow duration-200 md:pl-5 md:pr-7",
            stuck && STUCK_SHADOW,
          )}
        >
          {sectionNumber && (
            // Same badge as the Cards deck section header.
            <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-[1.125rem] font-medium leading-[0] text-primary-foreground">
              <span className="translate-x-[0.5px] leading-none">{sectionNumber}</span>
            </span>
          )}
          <h2 className="min-w-0 flex-1 truncate text-[1rem] font-normal text-foreground">{sectionName}</h2>
          <SaveIndicator status={saveStatus} />
          <button
            type="button"
            onClick={() => setNotesOpen((o) => !o)}
            aria-expanded={notesOpen}
            className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-foreground transition-colors hover:bg-black/5"
          >
            <SectionFieldLabel>Section notes</SectionFieldLabel>
            <ChevronDown
              className={cn("size-4 shrink-0 transition-transform", notesOpen && "rotate-180")}
              aria-hidden
            />
          </button>
        </div>
      </div>

      {showPanel && (
        // The section's own fields, on the band's grey and closing off its
        // rounded tile, so they read as part of the section header rather than as
        // one more card among its items. Full width of the band (same px-2 as
        // its padding) — they do not indent to the item column.
        <div
          className={cn(
            // -mt-3/pt-4 tucks this 0.75rem up under the band (z-10), so the
            // band's rounded bottom corners sit on this same grey, not on the page.
            "-mt-3 space-y-2 rounded-b-lg bg-[var(--surface-warm)] px-3 pb-4 pt-4 transition-shadow duration-300 md:px-5",
            flash && "ring-2 ring-inset ring-primary-500",
          )}
          onClick={onFieldFocus}
        >
          <SectionMinutesFields
            section={section}
            manual={manual}
            showNotes={notesOpen}
            boardMembers={boardMembers}
            votesLastMemberId={votesLastMemberId}
            motionsInNotes={motionsInNotes}
            recordedAt={recordedAt}
            onUpdate={onUpdate}
          />
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Page client
// ---------------------------------------------------------------------------

export default function MinutesReviewClient({
  layout = "forms",
  meeting,
  prefix,
  data,
  review,
  onSwitchView,
  googleDoc,
  googleDocDestination,
  onExported,
  finish,
  tourCards = false,
  tourTarget = null,
}: {
  /**
   * Stacked tiles ("forms"), or one entry at a time ("cards",
   * minutes-card-deck.tsx). AI minutes live in the shared left drawer in both
   * layouts. Same fields, same autosave, same drawers; only the frame differs.
   */
  layout?: "forms" | "cards";
  meeting: MinutesMeeting;
  prefix: string;
  /** Loaded and autosaved above both editors — see minutes-editor-switch. */
  data: MinutesData;
  /** The AI Review drawer's state, hoisted for the same reason `data` is.
   *  Null when the district has `aiMinutesReviewEnabled` off. */
  review: MinutesReviewState | null;
  onSwitchView: (view: MinutesEditorView) => void;
  /** Non-null once these minutes live in Google — the sheet then goes
   *  read-only and this is what it shows instead. Resolved above both editors
   *  in minutes-editor-switch. */
  googleDoc: MinutesGoogleDocExport | null;
  /** Where an export would land, for the confirmation dialog's copy. */
  googleDocDestination: MinutesGoogleDocTargets;
  /** null hands the page back to the editable draft after a disconnect. */
  onExported: (doc: MinutesGoogleDocExport | null) => void;
  /** Google or Finalize, per Settings › Minutes Tools — see finish-in.ts. */
  finish: MinutesFinish;
  /** The Draft Minutes tour is on a Cards step: open on the first item. */
  tourCards?: boolean;
  /** Active guided-tour target — opens the AI drawer for AI steps. */
  tourTarget?: string | null;
}) {
  // Minute Maker is in FREE's trial on the released meeting.
  const isProEnabled = useProEnabledFor(meeting.id);
  const router = useRouter();
  const searchParams = useSearchParams();
  const agendaHref = `${prefix}/meetings/${meeting.id}/edit`;
  const goToAgenda = () => router.push(agendaHref);

  /**
   * Editing has moved to Google — this page is now a window onto the Doc.
   *
   * Everything the sheet offered for CHANGING these minutes goes with it. The
   * autosaving cards are replaced by the preview, and Print goes because it
   * downloads the rows below, which stop being the draft the moment the Doc
   * exists: handing someone a document that looks official and is a week
   * behind is worse than not offering it. The List / Cards toggle goes for a
   * duller reason — both drawings show the same Doc, so it would move nothing.
   *
   * The Agenda and AI Review drawers stay. They read rather than write, and
   * checking a draft against the agenda is exactly what happens between the
   * hand-over and the board approving it.
   */
  const exported = googleDoc !== null;

  // Loading, autosave and the recorded-time rules live in use-minutes-data. The
  // hook itself lives above this component so the rows survive a switch between
  // List and Cards.
  const {
    loading,
    error,
    aiNotes,
    aiNotesLoading,
    aiError,
    aiErrorCode,
    aiGenerationView,
    refreshAiNotes,
    manualNotes,
    sectionData,
    boardMembers,
    votesLastMemberId,
    starAssignments,
    saveStatus,
    sectionSaveStatus,
    updateItem,
    updateSection,
    recordedAtField,
  } = data;
  const cards = layout === "cards";

  const [showGenerateModal, setShowGenerateModal] = useState(false);

  // Step 3's downloads, from the draft rows, with a Google Docs copy in the menu
  // whichever way the district finishes: the copy is a snapshot, not the door.
  const downloads = useMinutesDownloads({ meetingId: meeting.id, prefix, flush: data.flushPending });

  // Auto-open the generate modal when arrived from Tools (`?generate=1`), but
  // only if no existing AI minutes are available to review and no run is
  // already working — otherwise Tools sends a district that is mid-run
  // straight into starting a second one. Wait for the background AI fetch
  // so we do not open the modal before knowing a run already exists.
  useEffect(() => {
    if (searchParams.get("generate") !== "1") return;
    if (loading || aiNotesLoading) return;
    if (aiNotes || aiGenerationView.shouldPoll) return;

    setShowGenerateModal(true);
    const params = new URLSearchParams(searchParams.toString());
    params.delete("generate");
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [searchParams, loading, aiNotesLoading, aiNotes, aiGenerationView.shouldPoll, router]);

  /** Which entry the page is sitting on, for the Agenda drawer's highlight
   *  and the AI Minutes column. Forms: set only by clicking a tile (or a
   *  drawer jump) — not by scroll, so fast scrolling does not flash the AI
   *  column through every entry that passes. */
  const [activeKey, setActiveKey] = useState<string | null>(null);
  // Manual-side flash when a drawer entry is clicked to scroll the editor here.
  const [flashEntity, setFlashEntity] = useState<string | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear any pending flash timers on unmount.
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  const { blockIndex, entityByBlock } = useMemo(
    () => buildAiBindings(aiNotes, meeting.sections),
    [aiNotes, meeting.sections],
  );

  // Cards layout: every visible section and item, in agenda order.
  const cardEntries = useMemo<CardEntry[]>(
    () =>
      meeting.sections
        .filter((s) => !s.isPrivate)
        .flatMap((section) => {
          const { prefix: sectionNumber, name: sectionName } = splitTitle(section.title);
          return [
            {
              key: `section:${section.id}`,
              kind: "section" as const,
              sectionNumber,
              sectionName,
              itemTitle: null,
              itemTitles: section.items.filter((i) => !i.isPrivate).map((i) => i.title),
            },
            ...section.items
              .filter((i) => !i.isPrivate)
              .map((item) => ({
                key: `item:${item.id}`,
                kind: "item" as const,
                sectionNumber,
                sectionName,
                itemTitle: item.title,
                skipped: manualNotes[item.id]?.skipped === true,
              })),
          ];
        }),
    [meeting.sections, manualNotes],
  );
  // The card on screen is the page's activeKey, so the Agenda drawer marks
  // and jumps to it exactly as it does for the stacked layout. Before anything
  // has been chosen it is the first entry.
  const cardKey =
    activeKey && cardEntries.some((e) => e.key === activeKey)
      ? activeKey
      : ((tourCards ? cardEntries.find((e) => e.kind === "item") : undefined)?.key ?? cardEntries[0]?.key ?? null);

  // Cards always have a card on screen — that is the entry the AI drawer (and
  // Agenda highlight) follow, even before a field is focused. List still
  // waits for a click / jump so scrolling does not flash the AI column.
  const focusKey = cards ? cardKey : activeKey;

  // The AI block for the entry in focus — stays selected until focus moves,
  // rather than flashing off after a second.
  const highlightIdx = (() => {
    if (!focusKey) return null;
    const idx = blockIndex.get(focusKey);
    return idx == null || idx < 0 ? null : idx;
  })();
  const aiLabels = useMemo(
    () => aiBlockLabels(entityByBlock, meeting.sections),
    [entityByBlock, meeting.sections],
  );

  // Focusing a field moves the drawers to that entry: the Agenda outline's
  // highlight, and the AI column's open section (see MinutesDrawers).
  // Forms tiles call this on click; the Cards deck still uses focus.
  const onFocusEntity = setActiveKey;

  // Bringing the page up to an entry — what both drawers do, and what a
  // hash deep link does too.
  const jumpToEntity = useCallback((entityKey: string) => {
    // Cards: the entry becomes the card on screen; there is nothing to scroll.
    if (cards) {
      setActiveKey(entityKey);
      return;
    }
    const el = document.querySelector(`[data-entity="${entityKey}"]`);
    if (!el) return;
    setActiveKey(entityKey);
    el.scrollIntoView({ behavior: "smooth", block: "start" });
    setFlashEntity(entityKey);
    if (flashTimer.current) clearTimeout(flashTimer.current);
    flashTimer.current = setTimeout(() => setFlashEntity(null), 1400);
  }, [cards]);

  // Reverse sync: clicking an AI block scrolls the matching editor card into
  // view and flashes it.
  const scrollToEntity = useCallback(
    (idx: number) => {
      const entityKey = entityByBlock.get(idx);
      if (entityKey) jumpToEntity(entityKey);
    },
    [entityByBlock, jumpToEntity],
  );

  /**
   * The header's height reaches this page as `--editor-header-h`, published on
   * the content column by EditorHeader itself.
   *
   * Everything else that sticks or is scrolled to on this page sits below the
   * header, so each of them needs it: the section strips stick at it, and the
   * section and card `scroll-mt-*` values have to clear it or a jumped-to
   * entity lands underneath. It is measured rather than written down because
   * it is not a constant — the title uses a `clamp()`, so a narrow window
   * makes the header taller than a wide one, and `--banner-offset` sessions
   * change it again.
   */
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const columnRef = useRef<HTMLDivElement | null>(null);

  /** "No AI Minutes Generated Yet" / a run's progress — null when the
   *  district has Minute Maker off, which is the banner's own rule too. */
  const generationBanner = (inColumn: boolean) =>
    aiError && aiErrorCode !== "feature-off" ? (
      <AiGenerationBanner
        inColumn={inColumn}
        aiError={aiError}
        aiErrorCode={aiErrorCode}
        aiGenerationView={aiGenerationView}
        isProEnabled={isProEnabled}
        onGenerate={() => setShowGenerateModal(true)}
      />
    ) : null;

  // Tour steps that live in the AI Minutes drawer need it open.
  const forceAiDrawer =
    tourTarget === "minutes-tab-ai" ||
    tourTarget === "minutes-drawer-ai" ||
    tourTarget === "minutes-ai-actions"
      ? ("ai" as const)
      : null;

  // Autosave's progress across every entry, for the header Save: anything
  // writing beats a failure beats a fresh "saved".
  const allSaves = [...Object.values(saveStatus), ...Object.values(sectionSaveStatus)];
  const worstSave: SaveState = allSaves.includes("saving")
    ? "saving"
    : allSaves.includes("error")
      ? "error"
      : allSaves.includes("saved")
        ? "saved"
        : "idle";

  const visibleSections = meeting.sections.filter((s) => !s.isPrivate);
  const meetingDateLabel = new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

  return (
    <MinutesSpeakersProvider>
      {/* Agenda and AI Minutes, on one tab rail — Rendered unconditionally: the Agenda outline is
          worth having whether or not an AI run exists, and the AI tab hides
          itself when there is nothing to show. */}
      <MinutesDrawers
        meetingId={meeting.id}
        sections={visibleSections}
        meetingDateLabel={meetingDateLabel}
        aiNotes={aiNotes}
        highlightIdx={highlightIdx}
        activeKey={focusKey}
        onJump={jumpToEntity}
        onAiBlockClick={scrollToEntity}
        aiBlockLabels={aiLabels}
        onRegenerate={isProEnabled ? () => setShowGenerateModal(true) : undefined}
        regenerating={aiGenerationView.state === "regenerating"}
        aiLoaded={!aiNotesLoading}
        itemNotes={manualNotes}
        onUpdateItemNotes={(itemId, html) => updateItem(itemId, { notes: html })}
        // A committee meeting has no motion field to quote into.
        onUpdateMotion={meeting.motionsInNotes ? undefined : data.applyMotionQuote}
        voteRoster={{ members: boardMembers, votesLastMemberId, starAssignments }}
        showAllAi={exported}
        forceOpenId={forceAiDrawer}
        emptyAi={
          tourCards && !aiNotes
            ? <AiTourSample />
            : exported
              ? undefined
              : (generationBanner(true) ?? undefined)
        }
        review={review}
      />

      {/* The strip right of the column the meeting player's side panel takes
          when there is room for both (`useSideRoom` in minutes-drawers.tsx
          sets the width): the column re-centres in what is left. */}
      <div
        data-side-area
        // One eased move to wherever the side panel and the shelf leave room,
        // on the same curve and clock as #main-content's push (globals.css),
        // so the two land together instead of pulling against each other.
        className="transition-[padding] duration-300 ease-[ease] motion-reduce:transition-none"
        style={{ paddingLeft: "var(--minutes-side-inset, 0px)", paddingRight: "var(--minutes-side-reserve, 0px)" }}
      >
      {/* `data-content-column` is the drawer's measuring point: it decides
          whether the column has room beside it or the page has to push over
          — see use-left-dock-push.ts. Without it the drawer just floats over
          the page instead of making room. */}
      <div
        ref={columnRef}
        data-content-column
        className="mx-auto max-w-5xl px-4 md:px-6 pb-6 md:pb-10"
      >
        {/* Header — the shared editor header, same component and same row as
            agenda edit and item edit. The meeting is identified by the date
            tile at the head of the action group; the "{title} · {date}" line
            that used to sit under the heading is gone with it, as is the
            full-width meeting strip that briefly replaced it.

            Sticky. Close, back and List / Cards are
            the way out of this page, and they used to scroll away on a long
            draft while the section strip below stayed — so the only thing
            pinned to the top was the one piece of chrome that moves as you
            scroll past it, which read as the page jumping.

            Deliberately does not collapse on scroll: this header is one row
            and stays about 90px, and a collapse would make the page jump —
            on a draft with two or three sections, which is common, the
            height a collapse removes is most of the scrollable range. */}
        <EditorHeader
          innerRef={chromeRef}
          className="mb-6"
          // No hairline under the pinned header: the frozen section tile sits
          // right beneath it and already marks where the page scrolls under.
          edge={false}
          title="Edit Minutes"
          backLabel="Back to agenda"
          closeLabel="Close minutes editor"
          onLeave={goToAgenda}
          onLeaveIntent={() => router.prefetch(agendaHref)}
          actions={
            <>
              <MeetingDateTile date={meeting.date} meetingTitle={meeting.title} />
              {/* List / Cards — see minutes-editor-view.ts. */}
              {!exported && (
                <MinutesEditorToggle view={layout} onSwitch={onSwitchView} />
              )}
              {/* Gone with the rest once the minutes are in Google: the rows
                  stop being the draft, and a download of them would be stale. */}
              {exported && googleDoc && <MinutesGoogleDocDownloads doc={googleDoc} />}
              {!exported && (
                <DownloadSplitButton
                  onPdf={() => void downloads.downloadPdf()}
                  onPrint={() => void downloads.printPdf()}
                  printing={downloads.printing}
                  onWord={() => void downloads.downloadWord()}
                  onGoogle={finish.finishIn === "google" ? pressStep3 : pressStep3Alt}
                  googleLabel="Export to Google"
                />
              )}
              {/* The one-way door. Same capability as the Word download — taking the
                  minutes out as a document — with the editing attached. Gone
                  once it has been walked through: there is no second export
                  and no way back from this side. */}
              {/* Both doors, hidden: the stepper presses the district's default,
                  and its step-3 menu the other. */}
              {!exported && (
                <>
                  <MinutesFinalizeButton
                    meetingId={meeting.id}
                    prefix={prefix}
                    onBeforeFinalize={data.flushPending}
                    onFinalized={finish.onFinalized}
                    hideTrigger
                    alternate={finish.finishIn !== "app"}
                  />
                  <MinutesGoogleExportButton
                    meetingId={meeting.id}
                    prefix={prefix}
                    targets={googleDocDestination}
                    onExported={onExported}
                    hideTrigger
                    alternate={finish.finishIn === "app"}
                  />
                </>
              )}
              {/* Last, so it sits beside the close tile — where the item editor
                  keeps its own Save. */}
              {!exported && <MinutesSaveButton onSave={data.flushPending} autoStatus={worstSave} />}
            </>
          }
        />


        {!exported && (
          <MinutesStepper
            className="mb-5"
            current={2}
            exportLabel={finish.finishIn === "google" ? "Export to Google" : "Export Minutes"}
            altExportLabel={finish.finishIn === "google" ? "Export in BoardDrive" : "Export to Google"}
            exportIcon={
              finish.finishIn === "google" ? (
                <GoogleDriveIcon className="size-5" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/boarddrive-flat-mark.svg" alt="" className="size-5 object-contain" />
              )
            }
            altExportIcon={
              finish.finishIn === "google" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src="/boarddrive-flat-mark.svg" alt="" className="size-5 object-contain" />
              ) : (
                <GoogleDriveIcon className="size-5" />
              )
            }
            onCapture={() => router.push(`${prefix}/meetings/${meeting.id}?minutes=1`)}
            onCaptureIntent={() => router.prefetch(agendaHref)}
          />
        )}

        {exported && googleDoc && (
          <MinutesGoogleDocSheet
            doc={googleDoc}
            meetingTitle={meeting.title}
            meetingId={meeting.id}
            meetingDate={meeting.date}
            prefix={prefix}
            /* Same setter the export uses, run backwards: null puts the page
               back on the editable draft without a reload. */
            onDisconnected={() => onExported(null)}
          />
        )}

        {/* No "Re-run" button up here, unlike the row this replaced: once a
            run exists it is the AI Minutes drawer's own footer that shows it,
            next to the run's timestamp. */}
        {!exported && aiError && !loading && (
          <AiGenerationBanner
            aiError={aiError}
            aiErrorCode={aiErrorCode}
            aiGenerationView={aiGenerationView}
            isProEnabled={isProEnabled}
            onGenerate={() => setShowGenerateModal(true)}
          />
        )}

        {!exported && error && !loading && (
          <div className="rounded-lg bg-danger-bg px-4 py-3 text-sm text-danger">{error}</div>
        )}

        {!exported && !loading && !error && cards && cardKey && (
          <div data-tour="minutes-review-list">
            <MinutesCardDeck
              entries={cardEntries}
              currentKey={cardKey}
              onNavigate={setActiveKey}
              onFieldFocus={onFocusEntity}
              onToggleSkip={(entry) => {
                const [, id] = entry.key.split(":");
                updateItem(id, { skipped: !(manualNotes[id]?.skipped === true) });
              }}
              renderHeaderExtra={(entry) => {
                const [, id] = entry.key.split(":");
                return (
                  <SaveIndicator
                    status={(entry.kind === "section" ? sectionSaveStatus[id] : saveStatus[id]) ?? "idle"}
                  />
                );
              }}
              renderFields={(entry) => {
                const [, id] = entry.key.split(":");
                if (entry.kind === "section") {
                  const section = meeting.sections.find((sec) => sec.id === id);
                  if (!section) return null;
                  const manual = sectionData[id] ?? emptyItemData();
                  return (
                    <SectionMinutesFields
                      section={section}
                      manual={manual}
                      boardMembers={boardMembers}
                      votesLastMemberId={votesLastMemberId}
                      motionsInNotes={meeting.motionsInNotes === true}
                      recordedAt={recordedAtField("section", id, manual, sectionSaveStatus[id] ?? "idle")}
                      onUpdate={(fields) => updateSection(id, fields)}
                    />
                  );
                }
                const item = meeting.sections.flatMap((sec) => sec.items).find((i) => i.id === id);
                if (!item) return null;
                const manual = manualNotes[id] ?? emptyItemData();
                return (
                  <ItemMinutesFields
                    item={item}
                    manual={manual}
                    boardMembers={boardMembers}
                    votesLastMemberId={votesLastMemberId}
                    motionsInNotes={meeting.motionsInNotes === true}
                    recordedAt={recordedAtField("item", id, manual, saveStatus[id] ?? "idle")}
                    onUpdate={(fields) => updateItem(id, fields)}
                  />
                );
              }}
            />
          </div>
        )}

        {!exported && !loading && !error && !cards && (
          <div className="space-y-8" data-tour="minutes-review-list">
            {visibleSections.map((section) => {
              const visibleItems = section.items.filter((i) => !i.isPrivate);
              const { prefix: sectionPrefix, name } = splitTitle(section.title);
              return (
                <div
                  key={section.id}
                  data-entity={`section:${section.id}`}
                  // The chrome above is sticky now, so every offset here is
                  // measured from under it — see `--editor-header-h`. Without
                  // that addend a jumped-to section lands behind the header.
                  className="scroll-mt-[calc(3.5rem+var(--editor-header-h,0px))] space-y-3 md:scroll-mt-[var(--editor-header-h,0px)]"
                >
                  <SectionMinutesCard
                    section={section}
                    manual={sectionData[section.id] ?? emptyItemData()}
                    boardMembers={boardMembers}
                    votesLastMemberId={votesLastMemberId}
                    motionsInNotes={meeting.motionsInNotes === true}
                    flash={flashEntity === `section:${section.id}`}
                    recordedAt={recordedAtField("section", section.id, sectionData[section.id] ?? emptyItemData(), sectionSaveStatus[section.id] ?? "idle")}
                    sectionNumber={sectionPrefix}
                    sectionName={name}
                    saveStatus={sectionSaveStatus[section.id] ?? "idle"}
                    onUpdate={(fields) => updateSection(section.id, fields)}
                    onFieldFocus={() => onFocusEntity(`section:${section.id}`)}
                  />
                  {visibleItems.length > 0 && (
                    // Same tree as the Agenda outline: vertical bar under the
                    // section number, stubs into each item title. The bar sits
                    // left of the cards (not on their border); ml is the
                    // centre of the band's size-8 square (p-2 0.5rem + half of
                    // 2rem = 1.5rem), and pl-3 is the gap to the cards.
                    // !mt-0 + pt-2: kill the parent's space-y gap and put the
                    // room in padding instead, so the border runs up to the
                    // section tile's bottom edge rather than starting below it.
                    <div
                      className={cn(
                        "!mt-0 space-y-3 pl-3 pt-2",
                        sectionPrefix ? "ml-6" : "ml-3",
                      )}
                      style={{ borderLeft: `1.5px solid ${TREE_LINE}` }}
                    >
                      {visibleItems.map((item) => (
                        <ItemMinutesCard
                          key={item.id}
                          item={item}
                          // The agenda's own title ("A. Approval of Minutes"),
                          // matching the AI column; the section tile above
                          // already names the section.
                          label={item.title}
                          entityKey={`item:${item.id}`}
                          manual={manualNotes[item.id] ?? emptyItemData()}
                          boardMembers={boardMembers}
                          votesLastMemberId={votesLastMemberId}
                          motionsInNotes={meeting.motionsInNotes === true}
                          saveStatus={saveStatus[item.id] ?? "idle"}
                          flash={flashEntity === `item:${item.id}`}
                          active={activeKey === `item:${item.id}`}
                          recordedAt={recordedAtField("item", item.id, manualNotes[item.id] ?? emptyItemData(), saveStatus[item.id] ?? "idle")}
                          onUpdate={(fields) => updateItem(item.id, fields)}
                          onFieldFocus={() => onFocusEntity(`item:${item.id}`)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      </div>

      {showGenerateModal && (
        <GenerateNarrativeModal
          meetingId={meeting.id}
          meetingDate={meeting.date}
          onClose={() => {
            setShowGenerateModal(false);
            // Picks up the job the modal just queued, which flips the banner
            // into its "generating" state and starts the poll.
            void refreshAiNotes();
          }}
        />
      )}

    </MinutesSpeakersProvider>
  );
}
