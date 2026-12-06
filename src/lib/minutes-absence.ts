/**
 * Absences carried forward through a meeting's votes.
 *
 * A member marked absent at roll call is absent for every motion after it
 * until someone says otherwise, and a secretary re-ticking "Absent" on every
 * motion is the busywork this removes. The rule is deliberately short:
 *
 *   A motion nobody has voted on yet shows the members who were absent on the
 *   most recent EARLIER block that recorded anything — roll call or motion.
 *
 * "Most recent recorded block" rather than "anyone ever marked absent" is what
 * handles a late arrival: untick Absent on the motion where they walk in, and
 * every motion after it inherits from that one, where they are no longer
 * absent. It also means one block is the whole answer — no merging of marks
 * across the agenda to explain.
 *
 * Only an UNTOUCHED motion inherits. Once any vote on it is stored, the stored
 * map is the record and nothing is layered over it; the carried absences are
 * written into that map on the first mark (see MinutesModePanel), so the
 * minutes, the review workflow and the .docx read what the grid showed without
 * repeating this walk.
 *
 * Walk order is the motion tracker's: each section's own motion, then its
 * items. Plain module — safe for client components.
 */
import { itemStarKey, sectionStarKey } from "./motion-star";

export interface AbsenceSection {
  id: string;
  items: { id: string }[];
}

type VotesByKey = Record<string, Record<string, string> | undefined>;

/**
 * Block key (`section:<id>` / `item:<id>`) → member ids carried in as absent.
 * Every block in the meeting gets an entry, empty when nothing carries.
 */
export function carriedAbsences(
  sections: readonly AbsenceSection[],
  sectionVotes: VotesByKey,
  itemVotes: VotesByKey,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  let carry: string[] = [];

  const visit = (key: string, votes: Record<string, string> | undefined) => {
    out[key] = carry;
    const entries = Object.entries(votes ?? {});
    if (entries.length === 0) return;
    carry = entries.filter(([, v]) => v === "absent").map(([id]) => id);
  };

  for (const section of sections) {
    visit(sectionStarKey(section.id), sectionVotes[section.id]);
    for (const item of section.items) visit(itemStarKey(item.id), itemVotes[item.id]);
  }
  return out;
}

/**
 * The votes a motion grid should show: the stored map once anything is on it,
 * otherwise the carried absences.
 */
export function votesWithCarriedAbsences<V extends string>(
  stored: Record<string, V>,
  carried: readonly string[] | undefined,
): Record<string, V> {
  if (Object.keys(stored).length > 0 || !carried || carried.length === 0) return stored;
  const out: Record<string, V> = {};
  for (const id of carried) out[id] = "absent" as V;
  return out;
}

export interface AbsenceChange {
  /** Block key, as `carriedAbsences` returns them. */
  key: string;
  votes: Record<string, string>;
}

/**
 * The later motions to rewrite when one member's Absent mark changes on the
 * block at `fromKey` — the case a carry into untouched motions cannot reach:
 * roll call corrected the day after, when every motion already holds the rest
 * of the board's votes.
 *
 * Marked absent: each later block that has votes but no mark for this member
 * gets "absent". Unmarked: each later "absent" mark for them is removed. Both
 * walks stop at the member's first other mark (a vote, or "present"), because
 * that motion is proof they were in the room from there on — which is also
 * what keeps a late arrival's recorded votes from ever being overwritten.
 *
 * Blocks with no votes are skipped, not written: they still pick the absence
 * up through `carriedAbsences`, and writing one would create a row and stamp
 * a vote time on a motion nobody has acted on.
 */
export function propagateAbsence(
  sections: readonly AbsenceSection[],
  sectionVotes: VotesByKey,
  itemVotes: VotesByKey,
  fromKey: string,
  memberId: string,
  absent: boolean,
): AbsenceChange[] {
  const blocks: { key: string; votes: Record<string, string> | undefined }[] = [];
  for (const section of sections) {
    blocks.push({ key: sectionStarKey(section.id), votes: sectionVotes[section.id] });
    for (const item of section.items) blocks.push({ key: itemStarKey(item.id), votes: itemVotes[item.id] });
  }

  const start = blocks.findIndex((b) => b.key === fromKey);
  if (start === -1) return [];

  const changes: AbsenceChange[] = [];
  for (const { key, votes } of blocks.slice(start + 1)) {
    if (!votes || Object.keys(votes).length === 0) continue;
    const mark = votes[memberId];
    if (mark !== undefined && mark !== "absent") break;
    if (absent && mark === undefined) {
      changes.push({ key, votes: { ...votes, [memberId]: "absent" } });
    } else if (!absent && mark === "absent") {
      const next = { ...votes };
      delete next[memberId];
      changes.push({ key, votes: next });
    }
  }
  return changes;
}
