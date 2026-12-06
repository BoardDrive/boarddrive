/**
 * The "★ votes first" rotation — one source of truth for the motion tracking
 * PDF and Minutes Mode.
 *
 * Each motion table marks one board member with a star: the member who votes
 * first. The star rotates through the roster so the same person doesn't always
 * lead, and the member who votes last (typically the board president) is never
 * starred.
 *
 * Both surfaces have to land on the SAME person for the same motion, so two
 * things live here rather than in either renderer:
 *
 *   1. Block enumeration — the order the PDF walks the meeting (section motion
 *      first, then items; roll-call items and items without action text don't
 *      consume a slot). Minutes Mode looks up assignments by block key, so it
 *      inherits that order even though it only renders one section at a time.
 *   2. The starting offset — derived from the meeting id instead of
 *      Math.random(), so re-downloading the PDF stars the same people and the
 *      on-screen grid agrees, while different meetings still start at different
 *      points in the rotation.
 */
import { lastNameKey } from "./name-sort";

// Tenant setting naming the member who votes last (and is therefore never
// starred). Written by the motion tracking download dialog so the PDF and
// Minutes Mode share the choice. The sentinel below records an explicit "no
// one votes last" — distinct from an unset value, which falls back to the
// BOARD_PRESIDENT role.
export const VOTES_LAST_SETTING_KEY = "motionVotesLastMemberId";
export const VOTES_LAST_NONE = "NONE";

export interface StarMember {
  id: string;
  name: string;
}

export interface StarItem {
  id: string;
  recommendedAction?: string | null;
  recommendedActionType?: string | null;
}

export interface StarSection {
  id: string;
  motion?: string | null;
  items: StarItem[];
}

/** Assignment key for a section-level motion block. */
export function sectionStarKey(sectionId: string): string {
  return `section:${sectionId}`;
}

/** Assignment key for an item-level motion block. */
export function itemStarKey(itemId: string): string {
  return `item:${itemId}`;
}

/**
 * Deterministic starting offset (FNV-1a over the meeting id). Replaces the
 * random offset the PDF used to pick — same meeting, same rotation, every time.
 */
export function rotationOffset(seed: string, length: number): number {
  if (length <= 0) return 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % length;
}

/**
 * Members eligible for the star: alphabetical by last name (the order every
 * voting table uses), with the votes-last member removed.
 */
export function starRotation(
  members: StarMember[],
  votesLastMemberId: string | null
): StarMember[] {
  return members
    .filter((m) => m.id !== votesLastMemberId)
    .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)));
}

/**
 * Row order for one motion table: the roster rotated so the member who votes
 * first is on top, with the votes-last member pinned to the bottom.
 *
 * Rows are read top to bottom during the meeting, so this makes the table the
 * calling order — no starting mid-list and wrapping around. Falls back to plain
 * alphabetical when there's no star (roll-call tables, callers that don't track
 * a rotation).
 */
export function votingOrder(
  members: StarMember[],
  votesLastMemberId: string | null,
  starMemberId: string | null
): StarMember[] {
  const rotation = starRotation(members, votesLastMemberId);
  const votesLast = members.find((m) => m.id === votesLastMemberId) ?? null;

  const startAt = starMemberId ? rotation.findIndex((m) => m.id === starMemberId) : -1;
  const ordered =
    startAt > 0 ? [...rotation.slice(startAt), ...rotation.slice(0, startAt)] : rotation;

  return votesLast ? [...ordered, votesLast] : ordered;
}

/**
 * Map every motion block in the meeting to the member who votes first on it.
 * Keys come from sectionStarKey() / itemStarKey(). Returns an empty map when
 * there is nobody to star (no board members, or the only member votes last).
 */
export function buildStarAssignments(
  meetingId: string,
  sections: StarSection[],
  members: StarMember[],
  votesLastMemberId: string | null
): Record<string, string> {
  const rotation = starRotation(members, votesLastMemberId);
  const assignments: Record<string, string> = {};
  if (rotation.length === 0) return assignments;

  const offset = rotationOffset(meetingId, rotation.length);
  let blockIndex = 0;
  const assign = (key: string) => {
    assignments[key] = rotation[(offset + blockIndex) % rotation.length].id;
    blockIndex++;
  };

  for (const section of sections) {
    if (section.motion?.trim()) assign(sectionStarKey(section.id));

    for (const item of section.items) {
      const action = item.recommendedAction?.trim() ?? "";
      const actionType = item.recommendedActionType ?? "MOTION";
      // Roll-call items render an attendance table — no motion, no star.
      // Everything else needs action text to produce a voting table at all.
      if (actionType === "ROLL_CALL" || !action) continue;
      assign(itemStarKey(item.id));
    }
  }

  return assignments;
}

/**
 * Put a motion's recorded votes in the order they were called — the same row
 * order `votingOrder` gives the motion tracker — for a list that names members
 * only by the name someone wrote down (the AI minutes' individual votes).
 *
 * A vote is matched to the roster by full name, then by last name when that
 * is unique on the board ("Hartley" for "Dana Hartley"). Anything that matches
 * no one keeps a place at the END, in last-name order, rather than dropping
 * out: a vote the roster cannot place is still a vote someone recorded.
 */
export function orderVotesByRotation<T extends { memberName: string }>(
  votes: readonly T[],
  members: StarMember[],
  votesLastMemberId: string | null,
  starMemberId: string | null
): T[] {
  const order = votingOrder(members, votesLastMemberId, starMemberId);
  const norm = (name: string) => name.trim().toLowerCase().replace(/\s+/g, " ");
  const lastOf = (name: string) => norm(lastNameKey(name));
  const lastNameCounts = new Map<string, number>();
  for (const m of order) lastNameCounts.set(lastOf(m.name), (lastNameCounts.get(lastOf(m.name)) ?? 0) + 1);

  const position = (name: string): number => {
    const full = order.findIndex((m) => norm(m.name) === norm(name));
    if (full >= 0) return full;
    const last = lastOf(name);
    if ((lastNameCounts.get(last) ?? 0) === 1) {
      return order.findIndex((m) => lastOf(m.name) === last);
    }
    return -1;
  };

  return votes
    .map((vote, index) => ({ vote, index, at: position(vote.memberName) }))
    .sort((a, b) => {
      if (a.at >= 0 && b.at >= 0) return a.at - b.at;
      if (a.at >= 0) return -1;
      if (b.at >= 0) return 1;
      return lastNameKey(a.vote.memberName).localeCompare(lastNameKey(b.vote.memberName)) || a.index - b.index;
    })
    .map((entry) => entry.vote);
}

/**
 * Member ids in the order the printed minutes list names for one block — the
 * row order of the grid the secretary recorded it on. A motion follows
 * `votingOrder` (★ first, votes-last at the bottom); a roll call follows the
 * roll-call grid, which is plain last-name order with nobody pinned.
 */
export function printedVoteOrder(
  members: StarMember[],
  votesLastMemberId: string | null,
  starMemberId: string | null,
  isRollCall: boolean
): string[] {
  if (isRollCall) {
    return [...members]
      .sort((a, b) => lastNameKey(a.name).localeCompare(lastNameKey(b.name)))
      .map((m) => m.id);
  }
  return votingOrder(members, votesLastMemberId, starMemberId).map((m) => m.id);
}
