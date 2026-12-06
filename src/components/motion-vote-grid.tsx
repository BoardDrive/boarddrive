"use client";

import { useMemo } from "react";
import { splitName } from "@/lib/name-sort";
import { votingOrder } from "@/lib/motion-star";
import RecordedAt, { type RecordedAtField } from "@/components/recorded-at";
import { cn } from "@/lib/utils";

// "present" has no column here. It is what unticking Absent records: a member
// who walked in mid-meeting, stated explicitly so the absence carried in from
// roll call (see @/lib/minutes-absence) stops at this motion instead of being
// re-applied to a map that would otherwise be empty again.
export type Vote = "yes" | "no" | "abstain" | "absent" | "present";
export type MotionResult = "CARRIED" | "FAILED";

export interface BoardMember {
  id: string;
  name: string;
}

// Subset of the per-item minutes state that MotionVoteGrid actually reads/writes.
// Both MinutesModePanel's ItemMinutesData and AiNotesReviewModal's ItemData are
// structurally assignable to this shape.
export interface MotionVoteValue {
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
}

interface Props {
  members: BoardMember[];
  value: MotionVoteValue;
  onChange: (patch: Partial<MotionVoteValue>) => void;
  // Member who votes first on this motion — mirrors the ★ on the motion
  // tracking PDF, and puts that member on the top row so the grid reads in
  // calling order. Both come from @/lib/motion-star, so the same motion looks
  // the same on paper and on screen. Omit to hide the star and keep the rows
  // plain alphabetical.
  starMemberId?: string | null;
  // Member who votes last (never starred), pinned to the bottom row.
  votesLastMemberId?: string | null;
  // When the board acted on this motion, from `votedAt`. Omit (or pass null)
  // where no time is known — an AI review modal, a grid with no saved row yet.
  recordedAt?: RecordedAtField | null;
  /**
   * Drop the grid's own border/rounding in favor of a plain top divider —
   * for a host stacking this directly under a sibling field (Notes, the
   * motion field) inside one shared card. See RichTextEditor's matching prop.
   */
  attached?: boolean;
}

export default function MotionVoteGrid({
  members,
  value,
  onChange,
  starMemberId = null,
  votesLastMemberId = null,
  recordedAt = null,
  attached = false,
}: Props) {
  const sortedMembers = useMemo(
    () => votingOrder(members, votesLastMemberId, starMemberId),
    [members, votesLastMemberId, starMemberId],
  );

  if (members.length === 0) {
    return (
      <p
        className="text-xs italic"
        style={{
          color: "var(--text-muted)",
          borderTop: attached ? "1px solid var(--border-light)" : undefined,
          padding: attached ? "0.75rem 0" : undefined,
        }}
      >
        No board members on file — add board members to track motion votes.
      </p>
    );
  }

  const setVote = (memberId: string, vote: Vote) => {
    const nextVotes = { ...value.votes };
    if (nextVotes[memberId] === vote && vote === "absent") {
      nextVotes[memberId] = "present";
    } else if (nextVotes[memberId] === vote) {
      delete nextVotes[memberId];
    } else {
      nextVotes[memberId] = vote;
    }
    onChange({ votes: nextVotes });
  };

  // "Mark all" means everyone in the room: an absent member keeps their
  // Absent mark through both marking and clearing, or the one-click full-board
  // vote would record an aye from someone who wasn't there.
  const isAbsent = (id: string) => value.votes[id] === "absent";
  const attending = sortedMembers.filter((m) => !isAbsent(m.id));
  const allYes =
    attending.length > 0 && attending.every((m) => value.votes[m.id] === "yes");

  const toggleMarkAllYes = () => {
    const nextVotes: Record<string, Vote> = {};
    for (const m of sortedMembers) {
      if (isAbsent(m.id)) nextVotes[m.id] = "absent";
      else if (!allYes) nextVotes[m.id] = "yes";
    }
    onChange({ votes: nextVotes });
  };

  const setMotionBy = (memberId: string) => {
    if (value.motionByUserId === memberId) {
      onChange({ motionByUserId: null });
    } else if (value.secondedByUserId === memberId) {
      onChange({ secondedByUserId: null });
    } else if (value.motionByUserId === null) {
      onChange({ motionByUserId: memberId });
    } else if (value.secondedByUserId === null) {
      onChange({ secondedByUserId: memberId });
    }
  };

  const tally = { yes: 0, no: 0, abstain: 0, absent: 0 };
  for (const v of Object.values(value.votes)) if (v in tally) tally[v as keyof typeof tally]++;

  return (
    // No label above the grid: it always sits directly under the motion field,
    // whose own chip already names the motion — a second "Motion" heading over
    // the table was just repeating it.
    // The OUTER wrapper is full width when attached — its border-top is the
    // divider matching Notes/Motion's own full-width dividers, and letting it
    // size to `w-fit` (as the table itself still does, below) left that
    // divider stopping wherever the table's columns happened to end instead
    // of reaching the card's true edge. Non-attached keeps the original
    // w-fit: the grid is as wide as its columns need and sits at the left of
    // whatever space it's given — the name column used to be a 1fr track, so
    // on a wide card it swallowed all the slack and left the names stranded
    // far from their checkboxes.
    <div
      className={attached ? "w-full" : "w-fit max-w-full"}
      style={{
        // Attached: no top gap under the motion field — the table's own top
        // border is the only divider. Keep a little space below for tally/
        // Carried. Non-attached has no wrapper padding.
        padding: attached ? "0 0 0.75rem" : undefined,
      }}
    >
      {/* Groups the table with the tally/result rows below it. Attached
          (Draft Minutes / Minutes Mode) stretches to the card width;
          standalone stays fitted to its columns so Carried/Failed sit under
          the table rather than floating at the card's far edge. */}
      <div className={attached ? "w-full" : "w-fit max-w-full"}>
        <div
          className={cn(
            "grid max-w-full",
            attached ? "w-full overflow-hidden" : "w-fit overflow-hidden rounded-lg",
          )}
          style={{
            // Attached: only top/bottom rules — left/right are the column edge.
            borderTop: "1px solid var(--border-light)",
            borderBottom: "1px solid var(--border-light)",
            borderLeft: attached ? "none" : "1px solid var(--border-light)",
            borderRight: attached ? "none" : "1px solid var(--border-light)",
            // First name column eats leftover width when attached so the
            // vote columns stay fixed at the right edge of the card.
            gridTemplateColumns: attached
              ? "minmax(0,1fr) auto 4rem 3rem 3rem 3.5rem 3.5rem"
              : "auto auto 4rem 3rem 3rem 3.5rem 3.5rem",
          }}
        >
          {/* Header row — uses subgrid to inherit the parent's column sizing */}
          <div
            className="grid items-center px-2 py-1.5"
            style={{
              gridTemplateColumns: "subgrid",
              gridColumn: "1 / -1",
              background: "var(--surface-warm)",
              color: "var(--text)",
              fontSize: "0.8125rem",
            }}
          >
            <span
              className="text-right pr-2"
              style={{ gridColumn: "1 / span 2" }}
            >
              Member
            </span>
            <span className="text-center">Motion</span>
            <span className="text-center">Yes</span>
            <span className="text-center">No</span>
            <span className="text-center">Abstain</span>
            <span className="text-center">Absent</span>
          </div>

          {sortedMembers.map((m, idx) => {
            const vote = value.votes[m.id];
            const motionNum =
              value.motionByUserId === m.id
                ? 1
                : value.secondedByUserId === m.id
                  ? 2
                  : null;
            const { first, last } = splitName(m.name);
            // Heavier rule above the bottom row, mirroring the PDF's reminder that
            // this member votes last.
            const votesLast = idx > 0 && m.id === votesLastMemberId;
            return (
              <div
                key={m.id}
                className="grid items-center px-2 py-1.5"
                style={{
                  gridTemplateColumns: "subgrid",
                  gridColumn: "1 / -1",
                  borderTop: votesLast
                    ? "2px solid var(--text-light)"
                    : "1px solid var(--border-light)",
                  fontSize: "0.8125rem",
                }}
              >
                {/* pl-[4.5rem] is a deliberate gutter when the motion field sits
                  beside its label on the same row: it matches that label's
                  width so the tracker keeps a little room on its left instead
                  of running the names into its border. The ★ sits in that
                  gutter. Attached mode (Draft Minutes cards/forms, Minutes
                  Mode) puts the label above the field, so the gutter would
                  only push names away from the checkboxes — skip it there. */}
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-1 pr-4",
                    attached ? "" : "pl-[4.5rem]",
                  )}
                  style={{
                    color: "var(--text-muted)",
                    borderRight: "1px solid var(--border-light)",
                  }}
                  title={
                    starMemberId === m.id
                      ? `${m.name} — votes first`
                      : votesLast
                        ? `${m.name} — votes last`
                        : m.name
                  }
                >
                  <span
                    aria-hidden={starMemberId !== m.id}
                    style={{
                      color: "var(--accent-600)",
                      fontSize: "0.875rem",
                      lineHeight: 1,
                      visibility: starMemberId === m.id ? "visible" : "hidden",
                    }}
                  >
                    ★
                  </span>
                  {starMemberId === m.id && (
                    <span className="sr-only">Votes first: </span>
                  )}
                  <span className="truncate ml-auto text-right">{first}</span>
                </span>
                <span
                  className="truncate text-right font-semibold pl-2 pr-2"
                  style={{ color: "var(--text)" }}
                  title={m.name}
                >
                  {last}
                </span>
                <MotionCell
                  num={motionNum}
                  onClick={() => setMotionBy(m.id)}
                  memberName={m.name}
                />
                <VoteCell
                  checked={vote === "yes"}
                  onClick={() => setVote(m.id, "yes")}
                  ariaLabel={`${m.name} voted yes`}
                />
                <VoteCell
                  checked={vote === "no"}
                  onClick={() => setVote(m.id, "no")}
                  ariaLabel={`${m.name} voted no`}
                />
                <VoteCell
                  checked={vote === "abstain"}
                  onClick={() => setVote(m.id, "abstain")}
                  ariaLabel={`${m.name} abstained`}
                />
                <VoteCell
                  checked={vote === "absent"}
                  onClick={() => setVote(m.id, "absent")}
                  ariaLabel={`${m.name} absent`}
                />
              </div>
            );
          })}

          {/* Mark all row */}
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
            <div />
            <button
              type="button"
              onClick={toggleMarkAllYes}
              aria-label={
                allYes ? "Clear all yes votes" : "Mark all members as yes"
              }
              className="mx-auto flex items-center justify-center rounded transition-colors"
              style={{
                width: "1.5rem",
                height: "1.5rem",
                border: `1.5px solid ${allYes ? "var(--accent-600)" : "var(--text-light)"}`,
                background: allYes ? "var(--accent-600)" : "transparent",
                color: "white",
              }}
            >
              {allYes && (
                <svg
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  className="w-3.5 h-3.5"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M4 10l4 4 8-8"
                  />
                </svg>
              )}
            </button>
            <div />
            <div />
            <div />
          </div>
        </div>

        <div
          className={cn(
            "mt-2 flex flex-wrap items-center gap-3",
            attached && "px-4",
          )}
          style={{ fontSize: "0.75rem" }}
        >
          <span style={{ color: "var(--text-muted)" }}>
            Tally: <strong style={{ color: "var(--text)" }}>{tally.yes}</strong>{" "}
            yes · <strong style={{ color: "var(--text)" }}>{tally.no}</strong>{" "}
            no ·{" "}
            <strong style={{ color: "var(--text)" }}>{tally.abstain}</strong>{" "}
            abstain ·{" "}
            <strong style={{ color: "var(--text)" }}>{tally.absent}</strong>{" "}
            absent
          </span>
          <span className="ml-auto inline-flex items-center gap-1">
            <ResultButton
              active={value.motionResult === "CARRIED"}
              onClick={() =>
                onChange({
                  motionResult:
                    value.motionResult === "CARRIED" ? null : "CARRIED",
                })
              }
              label="Carried"
              tone="success"
            />
            <ResultButton
              active={value.motionResult === "FAILED"}
              onClick={() =>
                onChange({
                  motionResult:
                    value.motionResult === "FAILED" ? null : "FAILED",
                })
              }
              label="Failed"
              tone="danger"
            />
          </span>
        </div>

        <div
          className={cn(
            "mt-1.5 flex flex-wrap items-center gap-3",
            attached && "px-4",
          )}
          style={{ fontSize: "0.75rem" }}
        >
          {starMemberId && (
            <span style={{ color: "var(--text-muted)" }}>
              <span style={{ color: "var(--accent-600)" }}>★</span> votes first
            </span>
          )}
          <RecordedAt field={recordedAt} />
        </div>
      </div>
    </div>
  );
}

function MotionCell({
  num,
  onClick,
  memberName,
}: {
  num: 1 | 2 | null;
  onClick: () => void;
  memberName: string;
}) {
  const active = num !== null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      aria-label={
        num === 1
          ? `${memberName} made the motion`
          : num === 2
            ? `${memberName} seconded the motion`
            : `Set motion role for ${memberName}`
      }
      className="mx-auto flex items-center justify-center rounded transition-colors font-bold"
      style={{
        width: "1.5rem",
        height: "1.5rem",
        fontSize: "0.75rem",
        border: `1.5px solid ${active ? "var(--accent-600)" : "var(--text-light)"}`,
        background: active ? "var(--accent-600)" : "transparent",
        color: active ? "white" : "var(--text-muted)",
      }}
    >
      {num ?? ""}
    </button>
  );
}

function VoteCell({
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
        <svg
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="3"
          className="w-3.5 h-3.5"
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M4 10l4 4 8-8"
          />
        </svg>
      )}
    </button>
  );
}

function ResultButton({
  active,
  onClick,
  label,
  tone,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  tone: "success" | "danger";
}) {
  const activeBg =
    tone === "success" ? "var(--success, #16a34a)" : "var(--danger, #dc2626)";
  return (
    <button
      type="button"
      onClick={onClick}
      className="px-2 py-1 rounded font-semibold uppercase tracking-wider"
      style={{
        fontSize: "0.625rem",
        letterSpacing: "0.08em",
        background: active ? activeBg : "transparent",
        color: active ? "white" : "var(--text-muted)",
        border: `1px solid ${active ? activeBg : "var(--border)"}`,
      }}
    >
      {label}
    </button>
  );
}
