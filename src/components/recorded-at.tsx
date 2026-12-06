"use client";

import { useEffect, useRef, useState } from "react";
import type { RecordedTime } from "@/lib/minutes-recorded-time";

/**
 * "Recorded 6:04 PM" — when the board acted on this item, shown in the footer
 * line of the roll call and motion grids, next to the counts it qualifies.
 *
 * The time is stamped automatically by the first vote that lands, and that
 * stamp is only ever as good as when the secretary got to the grid. So it is
 * correctable in place: click it, type the real time, done. The field is
 * hour-and-minute; the meeting's own date supplies the rest.
 *
 * Renders nothing when there is no time. An item whose votes were never
 * touched has none, and an empty space says that more honestly than a
 * placeholder would.
 */
export interface RecordedAtField {
  /** Formatted for reading, or null when nothing has been recorded. */
  display: RecordedTime | null;
  /** The same instant as `HH:MM` for the editor; "" when unset. */
  input: string;
  /** Omit to render read-only — an AI preview, a viewer without edit rights. */
  onCommit?: (hhmm: string) => void;
  /**
   * A first vote has been marked and its time has not come back yet. The save
   * is debounced and then round-trips, so without this the footer simply sits
   * empty for a second and the secretary cannot tell the app noticed her tap.
   */
  pending?: boolean;
}

/** Matches the inline spinner in ai-review-tile.tsx. */
function Spinner() {
  return (
    <span
      className="inline-flex items-center"
      role="status"
      title="Recording the time of this vote"
    >
      <span
        className="inline-block w-3 h-3 rounded-full shrink-0 animate-spin"
        style={{ border: "1.5px solid var(--text-light)", borderTopColor: "transparent" }}
        aria-hidden="true"
      />
      <span className="sr-only">Recording the time of this vote…</span>
    </span>
  );
}

export default function RecordedAt({ field }: { field?: RecordedAtField | null }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(field?.input ?? "");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  // The spinner stands in the slot the time is about to occupy, so the footer
  // does not reflow when it arrives.
  if (!field?.display) return field?.pending ? <Spinner /> : null;
  const { display, input, onCommit } = field;

  const open = () => {
    setDraft(input);
    setEditing(true);
  };

  const commit = () => {
    setEditing(false);
    // An unchanged field is not an edit — don't spend a write, and don't
    // re-stamp a time that is already right.
    if (draft && draft !== input) onCommit?.(draft);
  };

  if (editing) {
    return (
      <span className="inline-flex items-center gap-1" style={{ color: "var(--text-muted)" }}>
        <label htmlFor="recorded-at-input" className="sr-only">
          Time recorded
        </label>
        <input
          id="recorded-at-input"
          ref={inputRef}
          type="time"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
          className="rounded px-1 py-0.5"
          style={{
            border: "1px solid var(--accent-600)",
            background: "var(--card)",
            color: "var(--text)",
            fontSize: "0.75rem",
            fontVariantNumeric: "tabular-nums",
          }}
        />
      </span>
    );
  }

  const label = display.offMeetingDay ? "Entered " : "Recorded ";
  const body = (
    <>
      {label}
      <strong style={{ color: display.offMeetingDay ? "var(--text-muted)" : "var(--text)" }}>
        {display.text}
      </strong>
    </>
  );

  const title = display.offMeetingDay
    ? "First recorded after the meeting date — this is when it was entered, not when the board voted"
    : "When this was recorded during the meeting";

  if (!onCommit) {
    return (
      <span style={{ color: "var(--text-muted)", fontVariantNumeric: "tabular-nums" }} title={title}>
        {body}
      </span>
    );
  }

  return (
    <button
      type="button"
      onClick={open}
      title={`${title} — click to correct`}
      className="rounded px-1 -mx-1 underline decoration-dotted underline-offset-2"
      style={{
        // globals.css resets every button to 1rem in @layer base, which made
        // this read a size larger than the tally line around it.
        fontSize: "inherit",
        color: "var(--text-muted)",
        fontVariantNumeric: "tabular-nums",
        textDecorationColor: "var(--text-light)",
      }}
    >
      {body}
    </button>
  );
}
