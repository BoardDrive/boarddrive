"use client";

/**
 * List / Cards — the switch between the drawings of this page.
 *
 * The choice is written to localStorage as it is made, so it holds for the next
 * set of minutes too (see `minutes-editor-view.ts`); the editors themselves
 * swap in place, because the rows they write live above both of them in
 * `minutes-editor-switch.tsx`.
 */

import { cn } from "@/lib/utils";
import {
  storeMinutesEditorView,
  type MinutesEditorView,
} from "@/lib/minutes-editor-view";

const OPTIONS: { value: MinutesEditorView; label: string; title: string }[] = [
  {
    value: "forms",
    label: "List",
    title: "List — every agenda entry on one page, each with its own notes, motion and votes",
  },
  {
    value: "cards",
    label: "Cards",
    title: "Cards — one agenda entry at a time, with its AI minutes beside it",
  },
];

export default function MinutesEditorToggle({
  view,
  onSwitch,
  className,
}: {
  view: MinutesEditorView;
  onSwitch: (next: MinutesEditorView) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="Minutes editor layout"
      data-tour="minutes-editor-toggle"
      className={cn(
        // h-12 to match CHROME_BUTTON_CLASS's size-12 print/close buttons it
        // sits beside (src/lib/editor-chrome.ts).
        "inline-flex h-12 shrink-0 items-center gap-0.5 rounded-lg p-1",
        className
      )}
      style={{ background: "rgba(0,0,0,0.06)" }}
    >
      {OPTIONS.map((option) => {
        const selected = option.value === view;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={selected}
            data-tour={`minutes-view-${option.value}`}
            title={option.title}
            onClick={() => {
              if (selected) return;
              storeMinutesEditorView(option.value);
              onSwitch(option.value);
            }}
            className="h-full rounded-md px-3 text-sm font-medium transition-colors"
            style={{
              background: selected ? "var(--card)" : "transparent",
              color: selected ? "var(--text)" : "var(--text-muted)",
              boxShadow: selected ? "var(--shadow-sm)" : "none",
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
