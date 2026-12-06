"use client";

/**
 * Pick how much narrative one agenda item gets.
 *
 * The four tiers were generated together (see
 * `generateItemNarratives`), so switching between them is instant and costs
 * nothing — which is the point. A picker that spun for ten seconds per change
 * would be a chore, and she would stop using it and write the item by hand.
 *
 * ── Inserting is a one-way door, and is treated like one ────────────
 *
 * Picking writes into `itemMinutes.notes`, which is the secretary's work
 * product. Generation NEVER writes there on its own — that column is
 * `.unique()` per item and overwriting it destroys her edits, so the insert
 * only happens when she asks for it.
 *
 * On a second pick the component asks `notesAreUnedited`: if what is there is
 * still exactly one of the four renderings, it replaces silently, because
 * switching tiers on untouched text is the normal motion and a confirm dialog
 * every time would make it feel expensive. If she has edited it, replacing
 * would throw away her writing, so it confirms first. That distinction is why
 * the check compares against the renderings themselves rather than trusting a
 * stored marker.
 */
import { useMemo, useState } from "react";
import { cn } from "@/lib/utils";
import { renderTierHtml, notesAreUnedited, TIERS, type Narratives, type Tier } from "./tiers";
import type { MinutesMotion } from "@/ee/ai/minutes-shared";

const TIER_LABEL: Record<Tier, string> = {
  0: "None",
  1: "Topic",
  2: "Summary",
  3: "Discussion",
};

/** What each tier answers. They are not three lengths of one paragraph, and
 *  saying so is what gives her a reason to pick one. */
const TIER_HINT: Record<Tier, string> = {
  0: "No narrative — the motion and vote only.",
  1: "One sentence naming what was discussed.",
  2: "A short paragraph covering what was said.",
  3: "What happened, in the order it happened.",
};

export interface TierPickerProps {
  narratives: Narratives | null;
  motions: MinutesMotion[];
  /** Preselected from `defaultTierFor` — she corrects a couple rather than
   *  choosing for every item. */
  defaultTier: Tier;
  /** Current contents of this item's notes, to detect her edits. */
  currentNotes: string;
  onInsert: (html: string) => void;
  className?: string;
}

export function TierPicker({
  narratives,
  motions,
  defaultTier,
  currentNotes,
  onInsert,
  className,
}: TierPickerProps) {
  const [selected, setSelected] = useState<Tier>(defaultTier);
  const [confirming, setConfirming] = useState(false);

  // Tier 0 is always offered; the rest need narratives to render.
  const available = useMemo<Tier[]>(
    () => (narratives ? [...TIERS] : [0]),
    [narratives]
  );

  const previewHtml = useMemo(
    () => renderTierHtml(selected, narratives, motions),
    [selected, narratives, motions]
  );

  const unedited = useMemo(
    () => notesAreUnedited(currentNotes, narratives, motions),
    [currentNotes, narratives, motions]
  );

  const doInsert = () => {
    onInsert(previewHtml);
    setConfirming(false);
  };

  return (
    <div className={cn("flex flex-col gap-3", className)}>
      <div
        role="radiogroup"
        aria-label="Narrative length"
        className="flex flex-wrap gap-1.5"
      >
        {available.map((tier) => {
          const active = tier === selected;
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={active}
              title={TIER_HINT[tier]}
              onClick={() => {
                setSelected(tier);
                setConfirming(false);
              }}
              className={cn(
                "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                active
                  ? "border-primary-900 bg-primary-900 text-white"
                  : "border-border text-text hover:bg-surface-warm"
              )}
            >
              {TIER_LABEL[tier]}
            </button>
          );
        })}
      </div>

      <p className="text-xs text-text-muted">{TIER_HINT[selected]}</p>

      {/* Read-only preview. `previewHtml` is built by renderTierHtml, which
          escapes every model-supplied string — nothing here renders markup
          that came back from a model. */}
      <div
        className="max-h-56 overflow-y-auto rounded-md border border-border-light bg-surface px-3 py-2 text-sm leading-relaxed text-text [&_p]:mb-2 [&_p:last-child]:mb-0"
        dangerouslySetInnerHTML={{ __html: previewHtml }}
      />

      {confirming ? (
        <div className="flex flex-col gap-2 rounded-md border border-warning bg-warning-bg px-3 py-2">
          <p className="text-xs text-text">
            You have edited these notes. Inserting replaces what you wrote.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={doInsert}
              className="rounded-md bg-primary-900 px-2.5 py-1 text-xs font-medium text-white"
            >
              Replace my notes
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-text hover:bg-surface-warm"
            >
              Keep what I wrote
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => (unedited ? doInsert() : setConfirming(true))}
          className="self-start rounded-md bg-primary-900 px-3 py-1.5 text-xs font-medium text-white transition-opacity hover:opacity-90"
        >
          {currentNotes.trim() ? "Replace notes with this" : "Insert into notes"}
        </button>
      )}
    </div>
  );
}
