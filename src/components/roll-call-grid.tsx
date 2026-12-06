"use client";

import { useMemo } from "react";
import { lastNameKey, splitName } from "@/lib/name-sort";
import RecordedAt, { type RecordedAtField } from "@/components/recorded-at";
import type { BoardMember, MotionVoteValue, Vote } from "@/components/motion-vote-grid";

/**
 * Attendance roll call — the Present/Absent twin of MotionVoteGrid.
 *
 * Reuses the per-item `votes` field to record presence: the stored value for
 * each member is "present" | "absent", cast through the existing Vote enum, so
 * the schema is unchanged. That is why the toggle here is two-state (click the
 * set value to clear it) rather than the motion grid's three.
 *
 * MinutesModePanel kept a private copy of this and the paper minutes editor
 * grew its own Here/Away pills; both now render this one. Three controls for
 * one job is how the rule about what a presence mark means drifts apart.
 */

interface Props {
  members: BoardMember[];
  // Widened from a votes-only shape so the same per-item state object that
  // feeds MotionVoteGrid can feed this without the caller narrowing it first.
  value: MotionVoteValue;
  onChange: (patch: Partial<MotionVoteValue>) => void;
  // When roll was called, from `votedAt`. Null until the first mark saves.
  recordedAt?: RecordedAtField | null;
  /** Match MotionVoteGrid: swap the outer margin for a top divider + padding
   *  when stacked directly under a sibling field inside one host card. */
  attached?: boolean;
  /** Heading above the grid. Hosts that already name the section pass null. */
  label?: string | null;
}

export default function RollCallGrid({
  members,
  value,
  onChange,
  recordedAt = null,
  attached = false,
  label = "Attendance Roll Call",
}: Props) {
  const sortedMembers = useMemo(
    () => [...members].sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name))),
    [members]
  );

  if (members.length === 0) {
    return (
      <p
        className="text-xs italic"
        style={{
          color: "var(--text-muted)",
          borderTop: attached ? "1px solid var(--border-light)" : undefined,
          padding: attached ? "0.75rem 1.125rem" : undefined,
        }}
      >
        No board members on file — add board members to track roll call.
      </p>
    );
  }

  const toggle = (memberId: string, presence: "present" | "absent") => {
    const next = { ...value.votes };
    if ((next[memberId] as string) === presence) {
      delete next[memberId];
    } else {
      next[memberId] = presence as Vote;
    }
    onChange({ votes: next });
  };

  // Carried over from the copy that lived in MinutesModePanel: a full board is
  // the common case, so marking everyone present and clearing the two who
  // weren't beats ticking every row.
  const allPresent = sortedMembers.every(
    (m) => (value.votes[m.id] as string | undefined) === "present",
  );
  const toggleMarkAllPresent = () => {
    if (allPresent) return onChange({ votes: {} });
    const next: Record<string, Vote> = {};
    for (const m of sortedMembers) next[m.id] = "present" as Vote;
    onChange({ votes: next });
  };

  const presentCount = Object.values(value.votes).filter((v) => (v as string) === "present").length;
  const absentCount = Object.values(value.votes).filter((v) => (v as string) === "absent").length;

  return (
    // Help's "Show me" for the attendance-and-votes topic rings this grid.
    <div
      data-tour="minutes-roll-call"
      style={{
        borderTop: attached ? "1px solid var(--border-light)" : undefined,
        padding: attached ? "0.75rem 1.125rem" : undefined,
      }}
    >
      {label && (
        <label
          className="block uppercase tracking-widest font-semibold mb-1.5"
          style={{ color: "var(--text-muted)", fontSize: "0.625rem", letterSpacing: "0.12em" }}
        >
          {label}
        </label>
      )}
      {/* w-fit, not full width — the same rule MotionVoteGrid follows, and for
          the same reason: a 1fr name track swallowed every bit of slack on a
          wide card and stranded the names far from their checkboxes. The two
          grids sit in the same footprint now. */}
      <div
        className="rounded-lg overflow-hidden grid w-fit max-w-full"
        style={{
          border: "1px solid var(--border-light)",
          gridTemplateColumns: "auto auto 5rem 5rem",
        }}
      >
        <div
          className="grid items-center px-2 py-1.5 font-semibold"
          style={{
            gridTemplateColumns: "subgrid",
            gridColumn: "1 / -1",
            background: "var(--surface, #f8f9fa)",
            color: "var(--text)",
            fontSize: "0.8125rem",
          }}
        >
          <span className="text-right pr-2" style={{ gridColumn: "1 / span 2" }}>Member</span>
          <span className="text-center">Present</span>
          <span className="text-center">Absent</span>
        </div>
        {sortedMembers.map((m) => {
          const presence = value.votes[m.id] as string | undefined;
          const { first, last } = splitName(m.name);
          return (
            <div
              key={m.id}
              className="grid items-center px-2 py-1.5"
              style={{
                gridTemplateColumns: "subgrid",
                gridColumn: "1 / -1",
                borderTop: "1px solid var(--border-light)",
                fontSize: "0.8125rem",
              }}
            >
              <span
                className="truncate text-right pr-4"
                style={{ color: "var(--text-muted)", borderRight: "1px solid var(--border-light)" }}
                title={m.name}
              >
                {first}
              </span>
              <span className="truncate text-right font-semibold pl-2 pr-2" style={{ color: "var(--text)" }} title={m.name}>
                {last}
              </span>
              <RollCallCell checked={presence === "present"} onClick={() => toggle(m.id, "present")} ariaLabel={`${m.name} present`} />
              <RollCallCell checked={presence === "absent"} onClick={() => toggle(m.id, "absent")} ariaLabel={`${m.name} absent`} />
            </div>
          );
        })}

        {/* Mark all present */}
        <div
          className="grid items-center px-2 py-1.5"
          style={{
            gridTemplateColumns: "subgrid",
            gridColumn: "1 / -1",
            borderTop: "1px solid var(--border-light)",
            fontSize: "0.8125rem",
            background: "var(--surface, #f8f9fa)",
          }}
        >
          <span
            className="truncate text-right pr-4 font-semibold"
            style={{ color: "var(--text)", gridColumn: "1 / span 2" }}
          >
            Mark all
          </span>
          <RollCallCell
            checked={allPresent}
            onClick={toggleMarkAllPresent}
            ariaLabel={allPresent ? "Clear all present marks" : "Mark all members as present"}
          />
          <div />
        </div>
      </div>
      <div className="mt-2 flex items-center gap-3 flex-wrap text-xs" style={{ color: "var(--text-muted)" }}>
        <span>
          Present: <strong style={{ color: "var(--text)" }}>{presentCount}</strong> · Absent: <strong style={{ color: "var(--text)" }}>{absentCount}</strong>
        </span>
        <RecordedAt field={recordedAt} />
      </div>
    </div>
  );
}

function RollCallCell({
  checked,
  onClick,
  ariaLabel,
}: {
  checked: boolean;
  onClick: () => void;
  ariaLabel: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={checked}
      aria-label={ariaLabel}
      className="mx-auto flex items-center justify-center rounded transition-colors"
      style={{
        width: "1.5rem",
        height: "1.5rem",
        border: `1.5px solid ${checked ? "var(--accent-600)" : "var(--text-light)"}`,
        background: checked ? "var(--accent-600)" : "transparent",
        color: "white",
      }}
    >
      {checked && (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="3" className="w-3.5 h-3.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M4 10l4 4 8-8" />
        </svg>
      )}
    </button>
  );
}
