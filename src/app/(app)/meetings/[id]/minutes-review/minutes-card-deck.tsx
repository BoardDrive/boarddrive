"use client";

/**
 * The Cards editor: the Draft Minutes one agenda entry at a time.
 *
 * Every section and every item is its own card, in agenda order. The card
 * holds the notes and motion for that one place; AI minutes live in the same
 * left drawer the List uses (`MinutesDrawers`), not beside the fields. The
 * arrows either side (or ← → when no field has the cursor, or Alt + ← → when
 * one does) slide to the previous or next card; the Agenda drawer jumps
 * anywhere.
 *
 * It is a layout of the Form editor, not a third editor: the fields are the
 * same components (`minutes-entry-fields.tsx`) writing through the same
 * autosaving hook, and "the current card" is the Form editor's own
 * `activeKey`, so the Agenda drawer highlights and jumps exactly as it does
 * there.
 *
 * Two cards are mounted only during a move — the one leaving and the one
 * arriving, keyed by entity so the leaving card's editor is the same instance
 * that was on screen and finishes any pending autosave on its way out.
 */

import { useCallback, useEffect, useState } from "react";
import { ChevronLeftIcon } from "@/components/ui/chevron-left-icon";
import { ChevronRightIcon } from "@/components/ui/chevron-right-icon";
import { CHROME_BUTTON_STYLE } from "@/lib/editor-chrome";
import { cn } from "@/lib/utils";
import {
  SKIPPED_TILE_BACKGROUND,
  SkipItemButton,
  SkippedItemMessage,
} from "@/components/minutes-skip";

export interface CardEntry {
  /** "section:<id>" / "item:<id>" — the same keys as data-entity. */
  key: string;
  kind: "section" | "item";
  /** "3" — empty for an unnumbered section. */
  sectionNumber: string;
  sectionName: string;
  /** The agenda item's own title ("A. Approval of Minutes"); null on a section. */
  itemTitle: string | null;
  /** On a section: titles of the items the deck shows under it (private ones
   *  are not in the deck). Used to name them in the section-notes tip. */
  itemTitles?: string[];
  /** On an item: left out of the minutes (see minutes-skip.tsx). */
  skipped?: boolean;
}

/** What a section card says where an item card has its item title tile. */
function Title({ children }: { children: string }) {
  return <em>{children}</em>;
}

function sectionItemsNote(titles: string[]): React.ReactNode {
  if (titles.length === 0) {
    return "This section has no items. Its notes are the only minutes for it.";
  }
  if (titles.length === 1) {
    return (
      <>
        This section has 1 item: <Title>{titles[0]}</Title>. Use this section notes area only for
        content that doesn&apos;t fit into that item.
      </>
    );
  }
  if (titles.length === 2) {
    return (
      <>
        This section has 2 items: <Title>{titles[0]}</Title> and <Title>{titles[1]}</Title>. Use
        this section notes area only for content that doesn&apos;t fit into one of those items.
      </>
    );
  }
  return (
    <>
      This section has {titles.length} items, starting with <Title>{titles[0]}</Title> and{" "}
      <Title>{titles[1]}</Title>. Use this section notes area only for content that doesn&apos;t
      fit into one of the included items.
    </>
  );
}

function entryLabel(e: CardEntry): string {
  if (e.kind === "item") return e.itemTitle ?? "";
  return e.sectionNumber ? `${e.sectionNumber}. ${e.sectionName}` : e.sectionName;
}

/** A key press that should move the deck: arrows outside any field, or with
 *  Alt from inside one (where a bare arrow moves the caret). */
function isDeckKey(e: KeyboardEvent): -1 | 1 | 0 {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return 0;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.shiftKey) return 0;
  const el = e.target as HTMLElement | null;
  const editing =
    !!el &&
    (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || !!el.closest("[contenteditable='true']"));
  if (editing && !e.altKey) return 0;
  // A dialog over the page owns its own keys.
  if (el?.closest("[role='dialog']")) return 0;
  return e.key === "ArrowRight" ? 1 : -1;
}

export default function MinutesCardDeck({
  entries,
  currentKey,
  onNavigate,
  renderHeaderExtra,
  renderFields,
  onToggleSkip,
  onFieldFocus,
  reservePx = 0,
}: {
  entries: CardEntry[];
  currentKey: string;
  onNavigate: (key: string) => void;
  /** Right end of the card's title row — the save indicator. */
  renderHeaderExtra: (entry: CardEntry) => React.ReactNode;
  renderFields: (entry: CardEntry) => React.ReactNode;
  /** Skip / un-skip an item entry. Absent: the tile has no trash button. */
  onToggleSkip?: (entry: CardEntry) => void;
  onFieldFocus: (key: string) => void;
  /** Height of anything drawn above the deck, taken off the card so the
   *  arrows and caption stay on screen. */
  reservePx?: number;
}) {
  const index = Math.max(0, entries.findIndex((e) => e.key === currentKey));
  const current = entries[index];
  const prev = entries[index - 1] ?? null;
  const next = entries[index + 1] ?? null;

  // The card on its way out, and which way the deck is moving. Set during
  // render on the change of card, so the leaving card is drawn in the same
  // frame the arriving one first is.
  const [shownKey, setShownKey] = useState(currentKey);
  const [leaving, setLeaving] = useState<{ key: string; dir: 1 | -1 } | null>(null);
  if (currentKey !== shownKey) {
    const from = entries.findIndex((e) => e.key === shownKey);
    setShownKey(currentKey);
    setLeaving(from >= 0 ? { key: shownKey, dir: index > from ? 1 : -1 } : null);
  }
  const leavingEntry = leaving ? entries.find((e) => e.key === leaving.key) ?? null : null;

  const step = useCallback(
    (dir: -1 | 1) => {
      const target = entries[index + dir];
      if (target) onNavigate(target.key);
    },
    [entries, index, onNavigate],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dir = isDeckKey(e);
      if (!dir) return;
      e.preventDefault();
      step(dir);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [step]);

  if (!current) return null;

  const card = (entry: CardEntry, role: "current" | "leaving") => {
    const motion =
      role === "leaving"
        ? leaving?.dir === 1
          ? "minutes-card-out-next"
          : "minutes-card-out-prev"
        : leaving
          ? leaving.dir === 1
            ? "minutes-card-in-next"
            : "minutes-card-in-prev"
          : "";
    return (
      <article
        key={entry.key}
        data-entity={entry.key}
        aria-hidden={role === "leaving" || undefined}
        inert={role === "leaving" || undefined}
        onAnimationEnd={role === "current" ? (e) => e.target === e.currentTarget && setLeaving(null) : undefined}
        onFocusCapture={role === "current" ? () => onFieldFocus(entry.key) : undefined}
        className={cn(
          "absolute inset-1 flex flex-col overflow-hidden rounded-2xl bg-card shadow-md",
          motion,
        )}
      >
        {entry.kind === "section" ? (
          <>
            <header className="flex min-h-12 shrink-0 items-center gap-3 bg-[var(--surface-warm)] py-3.5 pl-3 pr-3 md:pl-5 md:pr-7">
              {entry.sectionNumber && (
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-[1.125rem] font-medium leading-[0] text-primary-foreground">
                  <span className="translate-x-[0.5px] leading-none">{entry.sectionNumber}</span>
                </span>
              )}
              <h2 className="min-w-0 flex-1 truncate text-[1rem] font-medium text-text-secondary">
                {entry.sectionName}
              </h2>
              {renderHeaderExtra(entry)}
            </header>
            {/* Where an item card has its item tile: the same gray tile, saying
                what this section's own notes are for. */}
            <div className="shrink-0 px-3 pt-3 md:px-5">
              <p className="min-h-[54px] rounded-lg bg-[hsl(var(--shad-muted))] px-2 py-3 text-sm leading-snug text-text-muted md:px-4">
                {sectionItemsNote(entry.itemTitles ?? [])}
              </p>
            </div>
          </>
        ) : (
          <header className="flex shrink-0 flex-col">
            {/* Same section number / title treatment as the agenda editor. */}
            <div className="flex min-h-12 items-center gap-3 bg-[var(--surface-warm)] py-3.5 pl-3 pr-3 md:pl-5 md:pr-7">
              {entry.sectionNumber && (
                <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary text-[1.125rem] font-medium leading-[0] text-primary-foreground">
                  <span className="translate-x-[0.5px] leading-none">{entry.sectionNumber}</span>
                </span>
              )}
              <p className="min-w-0 flex-1 truncate text-[1rem] font-medium text-text-secondary">
                {entry.sectionName}
              </p>
              {renderHeaderExtra(entry)}
            </div>
            {/* The item is a gray tile inset from the card's edges, sized and
                colored like an item tile on the agenda editor (54px,
                --shad-muted, rounded-lg, px-4). White card below it. */}
            <div className="px-3 pt-3 md:px-5">
              <div
                className={cn(
                  "flex min-h-[54px] items-center gap-2 rounded-lg px-2 py-2 transition-colors md:px-4",
                  !entry.skipped && "bg-[hsl(var(--shad-muted))]",
                )}
                style={entry.skipped ? { background: SKIPPED_TILE_BACKGROUND } : undefined}
              >
                <h2 className="min-w-0 flex-1 truncate text-[1rem] font-normal text-foreground">
                  {entry.itemTitle}
                </h2>
                {onToggleSkip && (
                  <SkipItemButton
                    skipped={entry.skipped === true}
                    itemTitle={entry.itemTitle ?? undefined}
                    onToggle={() => onToggleSkip(entry)}
                  />
                )}
              </div>
            </div>
          </header>
        )}
        {entry.skipped ? (
          // Fields give way to one message; what was typed is kept.
          <SkippedItemMessage className="min-h-0 flex-1" />
        ) : (
          <section aria-label="Your Minutes" className="flex min-h-0 flex-1 flex-col" data-tour="minutes-card-notes">
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3 pt-3 md:px-5">
              {renderFields(entry)}
            </div>
          </section>
        )}
      </article>
    );
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-stretch gap-2 md:gap-4">
        <DeckArrow dir={-1} disabled={!prev} onClick={() => step(-1)} />
        {/* Tall enough to write in, short enough that the arrows and the
            caption stay on screen under the sticky header. */}
        <div
          className="relative h-[calc(100dvh-var(--editor-header-h,0px)-var(--banner-offset,0px)-6.5rem-var(--deck-reserve,0px))] min-h-[32rem] overflow-hidden"
          style={{ "--deck-reserve": `${reservePx}px` } as React.CSSProperties}
        >
          {leavingEntry && card(leavingEntry, "leaving")}
          {card(current, "current")}
        </div>
        <DeckArrow dir={1} disabled={!next} onClick={() => step(1)} />
      </div>
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 px-12 text-sm text-text-muted md:px-16">
        {prev ? (
          <button
            type="button"
            onClick={() => step(-1)}
            className="min-w-0 truncate text-left font-medium text-primary-800 hover:underline"
          >
            ‹ {entryLabel(prev)}
          </button>
        ) : (
          <span>Start of the agenda</span>
        )}
        <span className="tabular-nums">
          {index + 1} of {entries.length}
        </span>
        {next ? (
          <button
            type="button"
            onClick={() => step(1)}
            className="min-w-0 truncate text-right font-medium text-primary-800 hover:underline"
          >
            {entryLabel(next)} ›
          </button>
        ) : (
          <span className="text-right">End of the agenda</span>
        )}
      </div>
    </div>
  );
}

function DeckArrow({ dir, disabled, onClick }: { dir: -1 | 1; disabled: boolean; onClick: () => void }) {
  const Icon = dir === -1 ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      aria-label={dir === -1 ? "Previous card" : "Next card"}
      title={dir === -1 ? "Previous (Alt + ←)" : "Next (Alt + →)"}
      disabled={disabled}
      onClick={onClick}
      data-tour={dir === 1 ? "minutes-card-next" : undefined}
      // Same chrome fill as the 48px header tiles, but stretched to the card
      // height — size-12 would pin both axes, so width is fixed and height
      // comes from the grid row. my-1 matches the content card's inset-1 so
      // the buttons don't overshoot the visible rounded card.
      className="relative my-1 inline-flex w-12 shrink-0 items-center justify-center self-stretch rounded-2xl p-0 transition-colors disabled:cursor-default disabled:opacity-35"
      style={CHROME_BUTTON_STYLE}
    >
      <Icon size={20} className="absolute inset-0" />
    </button>
  );
}
