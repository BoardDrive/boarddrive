import { isWithinMeetingDay } from "@/lib/minutes-recorded-time";
import { DEFAULT_TIME_ZONE } from "@/lib/time-zones";

// Shared validation + helpers for Minutes Mode motion/vote data. Used by both
// the item-minutes and section-minutes API routes so their validation can't
// drift, plus stripHtml for turning an HTML recommended-action into the plain
// text the motion textarea / DOCX expect. Plain module — no server-only deps,
// safe to import from client components.

export type Vote = "yes" | "no" | "abstain" | "present" | "absent";
export const VOTE_VALUES: Vote[] = ["yes", "no", "abstain", "present", "absent"];
export const MOTION_RESULTS = ["CARRIED", "FAILED"] as const;
export type MotionResult = (typeof MOTION_RESULTS)[number];

export interface MinutesMotionUpdates {
  notes?: string;
  motionText?: string;
  motionByUserId?: string | null;
  secondedByUserId?: string | null;
  votes?: Record<string, Vote>;
  motionResult?: MotionResult | null;
  // Present only when the secretary corrected the time by hand. Its presence
  // is what switches the auto-stamp off for that request — see resolveVotedAt.
  votedAt?: Date | null;
}

export function isUuid(s: unknown): s is string {
  return typeof s === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}

export function parseVotes(input: unknown): Record<string, Vote> | { error: string } {
  if (input === null || input === undefined) return {};
  if (typeof input !== "object" || Array.isArray(input)) return { error: "votes must be an object" };
  const out: Record<string, Vote> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (!isUuid(k)) return { error: `votes key '${k}' is not a uuid` };
    if (typeof v !== "string" || !VOTE_VALUES.includes(v as Vote)) {
      return { error: `votes['${k}'] must be one of yes/no/abstain/present/absent` };
    }
    out[k] = v as Vote;
  }
  return out;
}

// Validates a request body and builds the partial updates object. Every field
// is independently optional; only fields present in the body are validated and
// included. Returns { error } with the message on the first invalid field.
export function buildMinutesMotionUpdates(
  body: unknown
): MinutesMotionUpdates | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const updates: MinutesMotionUpdates = {};

  if (b.notes !== undefined) {
    if (typeof b.notes !== "string") return { error: "notes must be a string" };
    if (b.notes.length > 2_000_000) return { error: "notes too large" };
    updates.notes = b.notes;
  }

  if (b.motionText !== undefined) {
    if (typeof b.motionText !== "string") return { error: "motionText must be a string" };
    updates.motionText = b.motionText;
  }

  if (b.motionByUserId !== undefined) {
    if (b.motionByUserId === null) updates.motionByUserId = null;
    else if (isUuid(b.motionByUserId)) updates.motionByUserId = b.motionByUserId;
    else return { error: "motionByUserId must be a uuid or null" };
  }

  if (b.secondedByUserId !== undefined) {
    if (b.secondedByUserId === null) updates.secondedByUserId = null;
    else if (isUuid(b.secondedByUserId)) updates.secondedByUserId = b.secondedByUserId;
    else return { error: "secondedByUserId must be a uuid or null" };
  }

  if (b.votes !== undefined) {
    const parsed = parseVotes(b.votes);
    if ("error" in parsed) return { error: parsed.error };
    updates.votes = parsed;
  }

  if (b.motionResult !== undefined) {
    if (b.motionResult === null || b.motionResult === "") {
      updates.motionResult = null;
    } else if (
      typeof b.motionResult === "string" &&
      (MOTION_RESULTS as readonly string[]).includes(b.motionResult)
    ) {
      updates.motionResult = b.motionResult as MotionResult;
    } else {
      return { error: "motionResult must be CARRIED, FAILED, or null" };
    }
  }

  if (b.votedAt !== undefined) {
    if (b.votedAt === null || b.votedAt === "") {
      updates.votedAt = null;
    } else if (typeof b.votedAt === "string") {
      const at = new Date(b.votedAt);
      if (Number.isNaN(at.getTime())) return { error: "votedAt must be an ISO timestamp or null" };
      updates.votedAt = at;
    } else {
      return { error: "votedAt must be an ISO timestamp or null" };
    }
  }

  return updates;
}

// Strip HTML tags to plain text and collapse whitespace. Used to seed the
// plain-text motion textarea / DOCX fallback from an HTML recommended action.
export function stripHtml(html: string): string {
  return (html || "")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// ── A motion the agenda didn't list ─────────────────────────────────────────
// The minutes editors draw a motion box where the agenda proposed one. When
// the board moves on something that had no recommended action, the secretary
// adds one with "Add motion" (Minutes Mode column, Form/Cards editors). Once
// anything is recorded the box stays on its own; these decide the rest.

/** Anything recorded for a motion: text, mover, seconder, a vote or a result. */
export function hasRecordedMotion(state: VoteBearingState & { motionText?: string | null }): boolean {
  return (
    (state.motionText ?? "").trim().length > 0 ||
    !!state.motionByUserId ||
    !!state.secondedByUserId ||
    hasVoteActivity(state)
  );
}

/**
 * Whether an item offers "Add motion": only a MOTION-type item with no
 * recommended action and nothing recorded yet. A Statement never does (it
 * belongs in the notes), nor a roll call, which has its own grid.
 */
export function itemOffersAddMotion(
  actionType: string | null | undefined,
  hasAgendaMotion: boolean,
  recorded: boolean,
): boolean {
  return (actionType ?? "MOTION") === "MOTION" && !hasAgendaMotion && !recorded;
}

/** Whether a section offers "Add motion": no agenda motion, nothing recorded. */
export function sectionOffersAddMotion(hasAgendaMotion: boolean, recorded: boolean): boolean {
  return !hasAgendaMotion && !recorded;
}

/** The patch that takes an added motion back out. */
export const CLEARED_MOTION = {
  motionText: "",
  motionByUserId: null,
  secondedByUserId: null,
  votes: {},
  motionResult: null,
} as const;

/** What CLEARED_MOTION overwrites, kept so the removal can be undone. */
export interface MotionSnapshot {
  motionText: string;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote>;
  motionResult: MotionResult | null;
}

/**
 * Read back exactly the fields CLEARED_MOTION is about to wipe. Applying the
 * result as a patch puts the motion back as it was. `votes` is copied, so a
 * later edit to the row cannot reach into the snapshot.
 */
export function snapshotMotion(row: {
  motionText?: string | null;
  motionByUserId?: string | null;
  secondedByUserId?: string | null;
  votes?: Record<string, Vote> | null;
  motionResult?: MotionResult | null;
}): MotionSnapshot {
  return {
    motionText: row.motionText ?? "",
    motionByUserId: row.motionByUserId ?? null,
    secondedByUserId: row.secondedByUserId ?? null,
    votes: { ...(row.votes ?? {}) },
    motionResult: row.motionResult ?? null,
  };
}

// ── When the board actually acted ───────────────────────────────────────────
//
// `votedAt` answers "when did this motion happen / when was roll call taken",
// which is NOT what `createdAt` answers. The row is inserted by the first save
// of ANY field, so a note typed while waiting for quorum — or a motion first
// ticked during next-morning review — would date the vote wrongly.
//
// Only votes and the result move it. `notes` and `motionText` are prose, typed
// early and edited again during cleanup. Mover and seconder are excluded too:
// both are routinely picked while the board is still discussing, sometimes
// many minutes before the vote, and a stamp taken then prints a time the board
// did not act at.

export interface VoteBearingState {
  // `unknown`, not Record<string, Vote>: the stored column is jsonb, so a row
  // read straight back from Drizzle hands this in untyped. The only question
  // asked of it is whether it holds any entries.
  votes?: unknown;
  motionByUserId?: string | null;
  secondedByUserId?: string | null;
  motionResult?: string | null;
}

/** True once the board has voted: a vote is marked or the result is set. */
export function hasVoteActivity(state: VoteBearingState): boolean {
  const votes = state.votes;
  const anyVotes =
    typeof votes === "object" &&
    votes !== null &&
    Object.keys(votes as Record<string, unknown>).length > 0;
  return anyVotes || state.motionResult != null;
}

/**
 * The `votedAt` to write, or `undefined` to leave the stored value alone.
 *
 * Stamps once, on the transition from no votes/result to some. Clears back to
 * null on the reverse transition, so a secretary who wipes a grid and retakes
 * the vote gets the second time rather than the first. A save that carries
 * only notes or motionText leaves both sides of the comparison equal and so
 * returns undefined — the column never moves.
 *
 * A body that carries `votedAt` is the secretary correcting the time by hand,
 * and it wins outright: the auto-stamp never overwrites or second-guesses a
 * correction, because the times most worth correcting are exactly the ones it
 * got wrong.
 *
 * The stamp itself only ever fires ON the meeting day. Ticking a forgotten
 * motion during next-morning review is not the board voting, and the clock
 * reading at that moment is not evidence of anything — so nothing is written
 * at all, rather than written and then explained away at display time. A time
 * on such an item can only come from a person typing it, which is a human
 * asserting it rather than the system guessing.
 */
export interface MeetingDayContext {
  /** The meeting's own `YYYY-MM-DD`. */
  meetingDate: string | null | undefined;
  /** The district's IANA zone. Defaults to Central. */
  timeZone?: string;
  /** Injectable for tests; the server clock otherwise. */
  now?: Date;
}

export function resolveVotedAt(
  existing: VoteBearingState & { votedAt?: Date | null },
  updates: MinutesMotionUpdates,
  ctx: MeetingDayContext
): Date | null | undefined {
  const { meetingDate, timeZone = DEFAULT_TIME_ZONE, now = new Date() } = ctx;
  if (updates.votedAt !== undefined) return updates.votedAt;

  const merged: VoteBearingState = {
    votes: updates.votes !== undefined ? updates.votes : existing.votes,
    motionResult:
      updates.motionResult !== undefined ? updates.motionResult : existing.motionResult,
  };

  const acted = hasVoteActivity(merged);
  const stamped = existing.votedAt != null;

  // Clearing is allowed on any day: removing a time invents nothing.
  if (!acted && stamped) return null;
  if (acted && !stamped) return isWithinMeetingDay(now, meetingDate, timeZone) ? now : undefined;
  return undefined;
}
