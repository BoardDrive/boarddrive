"use client";

/**
 * Minutes Mode's column, drawn like the Draft Minutes list.
 *
 * Everything below the drag bar: a warm section band at the top, grey item
 * tiles whose title bars freeze under it while the fields scroll, white fields
 * inside, roll call / motion + votes in their own white box. Data, autosave and
 * the pager all belong to MinutesModePanel — this only draws.
 *
 * It re-draws rather than imports the list's tiles because those live in an
 * app-router folder and are wired to the list's data hook, and this EE module
 * does not reach into an app-router folder (moving that folder would break
 * Minutes Mode).
 */

import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";
import RichTextEditor from "@/components/rich-text-editor";
import AddMotionButton, { RemoveMotionButton } from "@/components/add-motion-button";
import { useMotionUndo } from "@/components/motion-undo";
import MotionTextField from "@/components/motion-text-field";
import MotionVoteGrid, {
  type Vote,
  type MotionResult,
  type BoardMember,
} from "@/components/motion-vote-grid";
import RollCallGrid from "@/components/roll-call-grid";
import SectionPager from "@/components/section-pager";
import MinutesSaveButton from "@/components/minutes-save-button";
import { CHROME_BUTTON_CLASS, CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { SKIPPED_TILE_BACKGROUND, SkipItemButton, SkippedItemMessage } from "@/components/minutes-skip";
import type { RecordedAtField } from "@/components/recorded-at";
import {
  CLEARED_MOTION,
  snapshotMotion,
  type MotionSnapshot,
  hasRecordedMotion,
  itemOffersAddMotion,
  sectionOffersAddMotion,
  stripHtml,
} from "@/lib/minutes-motion";
import { itemStarKey, sectionStarKey } from "@/lib/motion-star";
import { splitTitle } from "@/lib/agenda-titles";
import type { PagerSection } from "@/lib/section-neighbors";
import type { Section } from "@/lib/types";
import { cn } from "@/lib/utils";
import { viewerFontStack } from "@/lib/viewer-font";

interface BlockData {
  notes: string;
  motionText: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
  skipped?: boolean;
}

type SaveStatus = "idle" | "saving" | "saved" | "error";
type SectionWithItems = Section & { items: Section["items"] };

const EMPTY: BlockData = {
  notes: "",
  motionText: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
};

const STUCK_SHADOW_WHEN_SCROLLED =
  "group-data-[scrolled=true]/body:shadow-[0_4px_10px_-2px_rgba(0,0,0,0.12)]";

function hasContent(html: string | null | undefined): boolean {
  return !!html && html.replace(/<[^>]+>/g, "").trim().length > 0;
}

/** Frozen at `top` inside its own scroll container (the list uses the window). */
type StickyState = "free" | "pinned" | "carried";

/**
 * Where a sticky element is against its freeze line: not there yet, held on it,
 * or past it (carried up and away at the end of its container).
 */
function useStuck(ref: RefObject<HTMLElement | null>, scroller: RefObject<HTMLElement | null>) {
  const [stuck, setStuck] = useState<StickyState>("free");
  useEffect(() => {
    const el = ref.current;
    const box = scroller.current;
    if (!el || !box) return;
    let frame = 0;
    const check = () => {
      frame = 0;
      const top = parseFloat(getComputedStyle(el).top) || 0;
      const diff = el.getBoundingClientRect().top - (box.getBoundingClientRect().top + top);
      setStuck(diff > 1 ? "free" : diff >= -1 ? "pinned" : "carried");
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(check);
    };
    check();
    box.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      box.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [ref, scroller]);
  return stuck;
}

function FieldLabel({ children }: { children: React.ReactNode }) {
  return <span className="block text-[1rem] font-normal text-text-muted">{children}</span>;
}

function ItemTile({
  scroller,
  title,
  value,
  shown,
  description,
  recommendedAction,
  seedMotion,
  actionType,
  motionsInNotes,
  members,
  starMemberId,
  votesLastMemberId,
  recordedAt,
  active,
  onActivate,
  onChange,
  onClearMotion,
  onRestoreMotion,
  materialize,
  notes = false,
}: {
  active: boolean;
  onActivate: () => void;
  /** Notes style: title set like the agenda's item title, green when active. */
  notes?: boolean;
  scroller: RefObject<HTMLElement | null>;
  title: string;
  value: BlockData;
  /** `value` with carried-over absences applied, for the vote grid. */
  shown: BlockData;
  description: string | null | undefined;
  recommendedAction: string;
  /** Start the motion field from `recommendedAction` (minutesSeedFromAgenda).
   *  Off, the field starts empty — the motion is still drawn whenever the
   *  agenda proposes one. */
  seedMotion: boolean;
  actionType: string;
  /** Committee meeting: no motion or roll-call fields; the notes carry them. */
  motionsInNotes: boolean;
  members: BoardMember[];
  starMemberId: string | null;
  votesLastMemberId: string | null;
  recordedAt: RecordedAtField | null;
  onChange: (patch: Partial<BlockData>) => void;
  /** Clear an added motion without carrying its absences into later motions. */
  onClearMotion: () => void;
  /** Put a removed motion back (Undo). Same write path as onClearMotion. */
  onRestoreMotion: (snapshot: MotionSnapshot) => void;
  materialize: (patch: Partial<BlockData>) => Partial<BlockData>;
}) {
  const titleRef = useRef<HTMLDivElement>(null);
  const sticky = useStuck(titleRef, scroller);
  // The freeze line is the gap an item naturally sits below the band (0.75rem),
  // so at rest the first title is already ON it — no slide before it freezes.
  // That makes "pinned" true from the first paint, so the shadow and the corner
  // strip also wait for the column to actually scroll.
  const stuck = sticky !== "free";
  const skipped = value.skipped === true;
  const takesMotion = actionType !== "ROLL_CALL" && actionType !== "STATEMENT";
  const agendaMotion = recommendedAction.trim().length > 0;
  const proposesMotion = takesMotion && agendaMotion;
  // Recorded from the stored row, not `shown`: carried absences are not the
  // secretary's own entries.
  const recorded = hasRecordedMotion(value);
  const motionUndo = useMotionUndo((_key, snapshot) => onRestoreMotion(snapshot));
  // "Add motion" opens an empty box; once anything is recorded the data keeps
  // it open, across reloads too.
  const [adding, setAdding] = useState(false);
  const offersAdd = !motionsInNotes && itemOffersAddMotion(actionType, agendaMotion, recorded);
  const hasMotion =
    !motionsInNotes && takesMotion && (agendaMotion || recorded || (adding && offersAdd));
  const isRollCall = !motionsInNotes && actionType === "ROLL_CALL";
  // The current item turns the tile light blue (as in the list); fields stay white.
  // In the Notes style it is light green, the colour that outlines the same
  // item on the agenda beside it.
  const activeFill = notes ? "bg-[var(--notes-active-bg)]" : "bg-primary-100";
  const fill = skipped ? undefined : active ? activeFill : "bg-[var(--surface-container-low)]";
  const { prefix: itemLetter, name: itemName } = splitTitle(title);

  return (
    <div
      className={cn("relative rounded-lg transition-colors duration-300", fill)}
      style={skipped ? { background: SKIPPED_TILE_BACKGROUND } : undefined}
      onClick={onActivate}
      onFocusCapture={onActivate}
    >
      {/* Opaque at all times, not only once the scroll detector says "stuck":
          the bar is always painted, so nothing can show through a frozen title
          if that detection lags or misses. At rest the bar is the tile's own
          colour and radius, so it is invisible; `stuck` only adds the shadow.
          No page-coloured strip travels with it: one did, and when a tile ended
          and its title was carried up under the section band, the strip showed
          as a white rectangle across the tile. The gutter between band and
          title is covered by the band's own backing instead. It freezes just under the
          section band, whose measured height is --minutes-band-h. */}
      <div
        ref={titleRef}
        className="sticky top-[calc(var(--minutes-band-h,3.5rem)+0.75rem)] z-[9] isolate rounded-lg"
      >
        {/* While pinned only: the column's colour behind the bar's two top
            corners. Without it the tile's own colour, running on up behind the
            bar, fills the rounded corners and they look square. Not while
            carried away — then it would show as a white block over the tile.
            Not tied to the "scrolled" flag either: that is written a frame after
            the compositor has moved the content, and for that frame the tile's
            blue showed above the bar. At rest this paints only the page ground
            that is already there. */}
        {sticky === "pinned" && (
          <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-3 bg-[var(--card)]" />
        )}
        <div
          className={cn(
            // No transition on the shadow: it used to fade in over 200ms while the
            // strips around it (instant) had already changed, so for those frames
            // the bar was half-lifted — a quick flash on the first scroll.
            "relative flex min-h-12 items-center justify-between gap-2 rounded-lg px-4 py-3",
            !skipped && fill,
            stuck && STUCK_SHADOW_WHEN_SCROLLED,
          )}
          style={skipped ? { background: SKIPPED_TILE_BACKGROUND } : undefined}
        >
          {notes ? (
            // Set like the agenda's item title (NotesSection), so the eye
            // matches "A." here to "A." there.
            <h3
              className="min-w-0 flex-1 flex text-foreground"
              style={{
                fontFamily: viewerFontStack("notes"),
                fontSize: "1.125rem",
                fontWeight: 700,
                letterSpacing: "-0.008em",
                lineHeight: 1.3,
              }}
            >
              {itemLetter && <span className="shrink-0" style={{ minWidth: "1.6em" }}>{itemLetter}.</span>}
              <span className="min-w-0 truncate">{itemLetter ? itemName : title}</span>
            </h3>
          ) : (
            <h3 className="min-w-0 flex-1 truncate text-[1rem] font-normal leading-none text-foreground">
              {title}
            </h3>
          )}
          <SkipItemButton
            skipped={skipped}
            itemTitle={title}
            onToggle={() => onChange({ skipped: !value.skipped })}
          />
        </div>
      </div>

      <div className="space-y-3 px-4 pb-4">
        {skipped ? (
          <SkippedItemMessage />
        ) : (
          <>
            <RichTextEditor
              content={value.notes || (description && hasContent(description) ? description : "")}
              onChange={(html) => {
                if (html !== value.notes) onChange({ notes: html });
              }}
              placeholder={
                motionsInNotes && actionType === "ROLL_CALL"
                  ? "Type notes and who attended…"
                  : motionsInNotes && proposesMotion
                    ? "Type notes, the motion and the vote…"
                    : "Type notes during the meeting…"
              }
              features="lists-and-tables"
              headerLabel={<FieldLabel>Notes</FieldLabel>}
            />
            {(isRollCall || hasMotion) && (
              <div className="overflow-hidden rounded-lg border border-border-light bg-card">
                {isRollCall && (
                  <RollCallGrid members={members} value={value} onChange={onChange} recordedAt={recordedAt} attached />
                )}
                {hasMotion && (
                  <>
                    <MotionTextField
                      value={value.motionText || (seedMotion ? recommendedAction : "")}
                      onChange={(v) => onChange({ motionText: v })}
                      attached
                      label="Motion"
                      labelStyle="plain"
                      maxHeight="none"
                    />
                    <MotionVoteGrid
                      members={members}
                      value={shown}
                      onChange={(patch) => onChange(materialize(patch))}
                      starMemberId={starMemberId}
                      votesLastMemberId={votesLastMemberId}
                      recordedAt={recordedAt}
                      attached
                    />
                    {!agendaMotion && (
                      <RemoveMotionButton
                        onClick={() => {
                          setAdding(false);
                          if (recorded) {
                            motionUndo.remember("motion", snapshotMotion(value));
                            onClearMotion();
                          }
                        }}
                      />
                    )}
                  </>
                )}
              </div>
            )}
            {!recorded && !adding && motionUndo.strip("motion")}
            {offersAdd && !adding && <AddMotionButton onClick={() => setAdding(true)} />}
          </>
        )}
      </div>
    </div>
  );
}

interface ListStyleProps {
  section: SectionWithItems | null;
  loaded: boolean;
  seedFromAgenda: boolean;
  /** Committee meeting: no motion or roll-call fields; the notes carry them. */
  motionsInNotes: boolean;
  members: BoardMember[];
  votesLastMemberId: string | null;
  starAssignments: Record<string, string>;
  absences: Record<string, string[] | undefined>;
  sectionData: Record<string, BlockData>;
  itemData: Record<string, BlockData>;
  saveStatus: SaveStatus;
  nextSection: PagerSection | null;
  bodyRef: RefObject<HTMLDivElement | null>;
  edgePadding: (baseRem: number) => CSSProperties;
  withCarried: (value: BlockData, carried: string[] | undefined) => BlockData;
  materializeCarried: (patch: Partial<BlockData>, stored: BlockData, shown: BlockData) => Partial<BlockData>;
  recordedAtField: (kind: "item" | "section", id: string, data: BlockData) => RecordedAtField | null;
  updateSection: (id: string, patch: Partial<BlockData>) => void;
  updateItem: (id: string, patch: Partial<BlockData>) => void;
  recordBlock: (kind: "item" | "section", id: string, patch: Partial<BlockData>) => void;
  /** Send every pending edit; resolves when they are saved. */
  /** Resolves `false` if a save failed — see MinutesSaveButton. */
  onSave: () => Promise<boolean | void>;
  onClose: () => void;
  onPagerNavigate: (sectionId: string, direction: "prev" | "next") => void;
  /** Notes style: section and item titles set like the agenda's, green active item. */
  notes?: boolean;
  /** The viewer draws one pager for both panes; leave this column's out. */
  sharedPager?: boolean;
  /** Told which item is being minuted, so the agenda can mark the same one. */
  onActiveItemChange?: (itemId: string | null) => void;
  /** Told when the section's own notes/motion are being minuted instead. */
  onSectionActiveChange?: (active: boolean) => void;
  /**
   * The secretary moved to a different item (or to the section's own notes).
   * Only on a change, never on a click inside the block already current, so
   * the agenda is brought along when they move on but left alone while they
   * work in one place.
   */
  onItemPicked?: (itemId: string) => void;
  onSectionPicked?: () => void;
}

export default function MinutesListStyleColumn({ bodyRef, ...p }: ListStyleProps) {
  const { section } = p;
  const sData = section ? (p.sectionData[section.id] ?? EMPTY) : EMPTY;
  // Keyed by section id, so the strip only shows under the section it came from.
  const sectionMotionUndo = useMotionUndo((sectionId, snapshot) => p.updateSection(sectionId, snapshot));
  const { prefix: number, name } = splitTitle(section?.title ?? "Minutes");
  const items = section?.items.filter((i) => !i.isPrivate) ?? [];

  // Same rule as the Draft Minutes list: open only when the secretary wrote
  // notes of their own (not the agenda description seeded into an untouched
  // field). Decided when the section's minutes arrive, not on every keystroke.
  const [notesOpen, setNotesOpen] = useState(false);
  const [decidedFor, setDecidedFor] = useState<string | null>(null);
  const decideKey = section && p.loaded ? section.id : null;
  if (decideKey !== decidedFor) {
    setDecidedFor(decideKey);
    // A committee meeting records a section's motion in its notes, so a
    // section that proposes one opens on them.
    if (section) {
      setNotesOpen(
        (hasContent(sData.notes) && sData.notes !== (section.description ?? "")) ||
          (p.motionsInNotes && hasContent(section.motion))
      );
    }
  }
  // The section's "Add motion" state, keyed by section so paging to another
  // section does not carry an open, empty box along.
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const sectionAgendaMotion = !!section && hasContent(section.motion);
  const sectionRecorded = hasRecordedMotion(sData);
  const sectionOffersAdd =
    !!section && !p.motionsInNotes && sectionOffersAddMotion(sectionAgendaMotion, sectionRecorded);
  const sectionAdding = !!section && addingFor === section.id;
  const showMotion =
    !!section &&
    !p.motionsInNotes &&
    (sectionAgendaMotion || sectionRecorded || (sectionAdding && sectionOffersAdd));
  const showPanel = notesOpen || showMotion || sectionOffersAdd;

  const [activeId, setActiveId] = useState<string | null>(null);
  const currentId = activeId && items.some((i) => i.id === activeId) ? activeId : (items[0]?.id ?? null);
  // The section's own band and notes/motion panel can be the current block
  // instead of an item: clicking or typing in them makes it so, an item takes
  // it back. Keyed by section, so paging on starts at the first item again.
  const [activeSectionFor, setActiveSectionFor] = useState<string | null>(null);
  const sectionActive = !!section && activeSectionFor === section.id;
  const activateSection = () => {
    if (!section) return;
    if (activeSectionFor !== section.id) p.onSectionPicked?.();
    setActiveSectionFor(section.id);
  };
  const itemActiveId = sectionActive ? null : currentId;
  const { onActiveItemChange, onSectionActiveChange } = p;
  useEffect(() => {
    onActiveItemChange?.(itemActiveId);
  }, [itemActiveId, onActiveItemChange]);
  useEffect(() => {
    onSectionActiveChange?.(sectionActive);
  }, [sectionActive, onSectionActiveChange]);
  useEffect(
    () => () => {
      onActiveItemChange?.(null);
      onSectionActiveChange?.(false);
    },
    [onActiveItemChange, onSectionActiveChange],
  );
  // Notes style: the current block's warm ground turns the same light green
  // as a current item tile.
  const sectionGround =
    p.notes && sectionActive ? "bg-[var(--notes-active-bg)]" : "bg-[var(--surface-warm)]";

  const bandRef = useRef<HTMLDivElement>(null);
  // The body's side padding (it differs by dock side — the handle overlaps one
  // edge), as CSS lengths, so the band's backing can reach across it.
  const bodyPad = p.edgePadding(1.25);
  const sidePad = { left: String(bodyPad.paddingLeft), right: String(bodyPad.paddingRight) };
  const bandPresent = p.loaded && !!section;
  // Scrolled at all: the band is frozen over moving content. At rest it joins
  // the notes panel under it (their colours continue each other); once content
  // moves, that same panel is still sliding under the band's bottom corners and
  // would fill them in, so the corners look square. So while scrolled the band
  // takes the column's colour, and frozen titles get their shadow and corner
  // strip.
  //
  // Held as a data attribute written straight to the DOM, NOT React state: the
  // first scroll used to set state, re-rendering the whole column — every
  // editor and vote grid — in the middle of the scroll, and that stall showed
  // as the first item's title jumping and snapping back. The styles that care
  // read `group-data-[scrolled=true]/body:` and nothing re-renders.
  useEffect(() => {
    const box = bodyRef.current;
    if (!box) return;
    const sync = () => {
      const on = box.scrollTop > 2;
      if ((box.dataset.scrolled === "true") !== on) box.dataset.scrolled = String(on);
    };
    sync();
    box.addEventListener("scroll", sync, { passive: true });
    return () => box.removeEventListener("scroll", sync);
  }, [bodyRef, bandPresent]);

  // The band's real height, published for the item titles to freeze under. It
  // is not a constant: an unnumbered section has no badge and a shorter band.
  useEffect(() => {
    const band = bandRef.current;
    const body = bodyRef.current;
    if (!band || !body) return;
    const publish = () => body.style.setProperty("--minutes-band-h", `${band.offsetHeight}px`);
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(band);
    return () => ro.disconnect();
  }, [bandPresent, bodyRef]);

  return (
    <>
      <div ref={bodyRef} className="group/body flex-1 space-y-3 overflow-y-auto pb-5" style={p.edgePadding(1.25)}>
        {!p.loaded || !section ? (
          <p className="text-sm" style={{ color: "var(--text-muted)" }}>
            Loading…
          </p>
        ) : (
          <>
            {/* Section band — freezes while the items scroll under it. Its
                notes/motion panel continues it in the same warm ground.

                The ground behind it is a backing strip over the TOP of the
                wrapper only (the 0.5rem above the band plus half the band), so
                items can't be seen above or beside it while frozen. It stops
                short of the bottom: the band's rounded bottom corners have to
                sit on the notes panel's warm colour, and a backing that ran
                the full height painted a white wedge into each of them.

                No margin under it only when the notes panel follows (the panel
                tucks up under the band's corners). With no panel the first
                item must start a full gap below the band: it used to start
                flush against it, which is above the 0.5rem its title freezes
                at, so the title was shoved down over its own notes from the
                first paint — and counted as "stuck", hence the shadow. */}
            <div
              ref={bandRef}
              className={cn("sticky top-0 z-20 pt-2 group-data-[scrolled=true]/body:bg-[var(--card)]", showPanel && "!mb-0")}
              onClick={activateSection}
              onFocusCapture={activateSection}
            >
              {/* Backing: the column's own colour, reaching out across the
                  body's side padding as well as over the tiles' width. A
                  frozen item title's shadow spreads ~10px sideways, so a
                  cover only as wide as the tiles let it show beside the
                  header whenever a tile slid up under it. Two flanks run the
                  band's full height OUTSIDE its edges (never under its
                  bottom corners, which sit on the notes panel's colour) and a
                  top strip spans all of it. */}
              <div aria-hidden className="pointer-events-none absolute top-0 h-8 bg-[var(--card)]" style={{ left: `calc(-1 * ${sidePad.left})`, right: `calc(-1 * ${sidePad.right})` }} />
              <div aria-hidden className="pointer-events-none absolute inset-y-0 bg-[var(--card)]" style={{ left: `calc(-1 * ${sidePad.left})`, width: sidePad.left }} />
              <div aria-hidden className="pointer-events-none absolute inset-y-0 bg-[var(--card)]" style={{ right: `calc(-1 * ${sidePad.right})`, width: sidePad.right }} />
              {/* The 0.75rem gutter under the band, where a frozen item title
                  stops short of it. Always on when no notes panel follows (it
                  paints only the page ground that is already there) — gated
                  on "scrolled" it appeared a frame after the content had moved,
                  and the next tile's top showed in the gutter for that frame.
                  With a panel it must wait: the panel tucks 12px up under the
                  band's corners, and a strip there would cut a gap between them
                  at rest. */}
              <div
                aria-hidden
                className={cn(
                  "pointer-events-none absolute top-full h-3 bg-[var(--card)]",
                  showPanel && "hidden group-data-[scrolled=true]/body:block",
                )}
                style={{ left: `calc(-1 * ${sidePad.left})`, right: `calc(-1 * ${sidePad.right})` }}
              />
              <div
                className={cn(
                  // No shadow when frozen, unlike Draft Minutes: this column shows
                  // one section at a time, so there is no previous section for
                  // the band to be lifted off.
                  "relative flex min-h-12 items-center gap-3 rounded-lg py-3 pl-4 pr-4 transition-colors duration-300",
                  sectionGround,
                )}
              >
                {p.notes ? (
                  // Set like the agenda's section title (NotesSection), number
                  // and all, in place of the navy number tile.
                  <h2
                    className="min-w-0 flex-1 truncate text-foreground"
                    style={{
                      fontFamily: viewerFontStack("notes"),
                      fontSize: "1.375rem",
                      fontWeight: 750,
                      letterSpacing: "-0.015em",
                      lineHeight: 1.2,
                    }}
                    title={section.title}
                  >
                    {section.title}
                  </h2>
                ) : (
                  <>
                    {number && (
                      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-[1.125rem] font-medium leading-[0] text-primary-foreground">
                        <span className="translate-x-[0.5px] leading-none">{number}</span>
                      </span>
                    )}
                    <h2 className="min-w-0 flex-1 truncate text-[1rem] font-normal text-foreground" title={section.title}>
                      {name}
                    </h2>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setNotesOpen((o) => !o)}
                  aria-expanded={notesOpen}
                  className="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-1 text-foreground transition-colors hover:bg-black/5"
                >
                  <span className="block shrink-0 text-[1rem] font-normal text-foreground">Section notes</span>
                  <svg
                    className={cn("size-4 shrink-0 transition-transform", notesOpen && "rotate-180")}
                    fill="none"
                    stroke="currentColor"
                    viewBox="0 0 24 24"
                    strokeWidth="2"
                    aria-hidden
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                  </svg>
                </button>
                {/* py-3 and pr-4, the item title bars' own padding. With the 36px
                    Close slot as the tallest thing in the row that makes both
                    60px; the list page's py-3.5 only matched because its tallest
                    thing there is the 32px number badge.

                    Same pr-4 as the item title bars. The item's skip button is a
                    36px target and these are 32px, so Close sits in a 36px
                    slot of its own: the two columns of buttons then share a
                    centre line by construction, not by a fudged number.

                    Save and close, in the band's own row: the item editor's
                    chrome tiles, scaled to the Section notes button beside
                    them (32px). Save runs the same cycle — disk, dashed spin,
                    green check — and follows autosave too. */}
                <MinutesSaveButton size="sm" onSave={p.onSave} autoStatus={p.saveStatus} />
                <span className="flex size-9 shrink-0 items-center justify-center">
                  <button
                    type="button"
                    onClick={p.onClose}
                    aria-label="Close Minutes Mode"
                    title="Close Minutes Mode"
                    className={cn(CHROME_BUTTON_CLASS, "size-8")}
                    style={CHROME_BUTTON_STYLE}
                  >
                    <svg className="size-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                </span>
              </div>
            </div>

            {showPanel && (
              <div
                className={cn("-mt-3 space-y-2 rounded-b-lg px-4 pb-4 pt-4 transition-colors duration-300", sectionGround)}
                onClick={activateSection}
                onFocusCapture={activateSection}
              >
                {notesOpen && (
                  <RichTextEditor
                    content={
                      sData.notes ||
                      (p.seedFromAgenda && section.description && hasContent(section.description)
                        ? section.description
                        : "")
                    }
                    onChange={(html) => {
                      if (html !== sData.notes) p.updateSection(section.id, { notes: html });
                    }}
                    placeholder={
                      p.motionsInNotes && hasContent(section.motion)
                        ? "Type notes, the motion and the vote…"
                        : "No notes recorded yet"
                    }
                    features="lists-and-tables"
                    headerLabel={<FieldLabel>Section notes</FieldLabel>}
                  />
                )}
                {showMotion && (
                  <div className="overflow-hidden rounded-lg border border-border-light bg-card">
                    <MotionTextField
                      value={
                        sData.motionText || (p.seedFromAgenda ? stripHtml(section.motion ?? "") : "")
                      }
                      onChange={(v) => p.updateSection(section.id, { motionText: v })}
                      attached
                      label="Motion"
                      labelStyle="plain"
                      maxHeight="none"
                    />
                    <MotionVoteGrid
                      members={p.members}
                      value={p.withCarried(sData, p.absences[sectionStarKey(section.id)])}
                      onChange={(patch) => {
                        const shown = p.withCarried(sData, p.absences[sectionStarKey(section.id)]);
                        p.recordBlock("section", section.id, p.materializeCarried(patch, sData, shown));
                      }}
                      starMemberId={p.starAssignments[sectionStarKey(section.id)] ?? null}
                      votesLastMemberId={p.votesLastMemberId}
                      recordedAt={p.recordedAtField("section", section.id, sData)}
                      attached
                    />
                    {!sectionAgendaMotion && (
                      <RemoveMotionButton
                        onClick={() => {
                          setAddingFor(null);
                          if (sectionRecorded) {
                            sectionMotionUndo.remember(section.id, snapshotMotion(sData));
                            p.updateSection(section.id, { ...CLEARED_MOTION });
                          }
                        }}
                      />
                    )}
                  </div>
                )}
                {!sectionRecorded && !sectionAdding && sectionMotionUndo.strip(section.id)}
                {sectionOffersAdd && !sectionAdding && (
                  <AddMotionButton label="Add section motion" onClick={() => setAddingFor(section.id)} />
                )}
              </div>
            )}

            {items.length === 0 ? (
              // A tile set like an item's title bar, in the section header's colour, so an empty
              // section reads as an (inert) entry rather than stray small print.
              <div className="flex min-h-12 items-center justify-center rounded-lg bg-[var(--surface-warm)] px-4 py-3 text-center text-[1rem] font-normal leading-none text-text-muted">
                No agenda items
              </div>
            ) : (
              items.map((item) => {
                const value = p.itemData[item.id] ?? EMPTY;
                const shown = p.withCarried(value, p.absences[itemStarKey(item.id)]);
                return (
                  <ItemTile
                    key={item.id}
                    scroller={bodyRef}
                    active={item.id === itemActiveId}
                    onActivate={() => {
                      if (item.id !== itemActiveId) p.onItemPicked?.(item.id);
                      setActiveId(item.id);
                      setActiveSectionFor(null);
                    }}
                    title={item.title}
                    value={value}
                    shown={shown}
                    description={p.seedFromAgenda ? item.description : null}
                    recommendedAction={item.recommendedAction ?? ""}
                    seedMotion={p.seedFromAgenda}
                    actionType={item.recommendedActionType ?? "MOTION"}
                    motionsInNotes={p.motionsInNotes}
                    members={p.members}
                    starMemberId={p.starAssignments[itemStarKey(item.id)] ?? null}
                    votesLastMemberId={p.votesLastMemberId}
                    recordedAt={p.recordedAtField("item", item.id, value)}
                    onChange={(patch) => p.recordBlock("item", item.id, patch)}
                    onClearMotion={() => p.updateItem(item.id, { ...CLEARED_MOTION })}
                    onRestoreMotion={(snapshot) => p.updateItem(item.id, snapshot)}
                    materialize={(patch) => p.materializeCarried(patch, value, shown)}
                    notes={p.notes}
                  />
                );
              })
            )}

            {p.sharedPager ? (
              // Room for the shared pager floating over the bottom of both panes.
              <div aria-hidden className="h-24" />
            ) : (
              <SectionPager
                compact
                next={p.nextSection}
                onNavigate={p.onPagerNavigate}
                onBackToTop={() => bodyRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
              />
            )}
          </>
        )}
      </div>
    </>
  );
}
