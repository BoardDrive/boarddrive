/**
 * Collapse motions that are the same vote reported twice.
 *
 * Section windows overlap, and one call can report a motion both on the
 * section and on an item. The copies rarely match word for word: a LHS
 * consent agenda came back once as the chair's verbatim "I move to approve
 * the consent agenda items as presented, including…" and once as the
 * model's own "Motion to approve the consent agenda as presented, including
 * the VIP photography contract…" — same 5-0-0 vote, printed twice. Matching
 * on exact wording kept both.
 *
 * Two motions are one vote when their outcomes agree (or one copy has none)
 * AND either:
 *   - their timestamps sit within MOTION_SAME_VOTE_MS of each other, or
 *   - their wording mostly overlaps and a timestamp is missing, or
 *   - their wording mostly overlaps, they sit in a CONSENT AGENDA block, and
 *     they are within CONSENT_SAME_VOTE_MS.
 *
 * The consent case exists because the first version missed it on a live run:
 * the chair's "I move to approve the consent agenda…" is stamped when the
 * reading begins, the model's paraphrase at the vote, and reading a dozen
 * items with dollar amounts aloud runs well past 45 seconds. A consent agenda
 * is adopted by one motion, so there the wording is the stronger evidence.
 * A pulled item voted on separately still keeps its own motion: "approve item
 * 8-G" shares too few words with the whole consent list to match.
 */
import type { MinutesMotion } from "@/ee/ai/minutes-shared";

/** How close two stamps must be to call them the same vote. */
export const MOTION_SAME_VOTE_MS = 45_000;

/** How far apart the two copies of a consent agenda's one motion can be
 *  stamped — the reading of the list sits between them. */
export const CONSENT_SAME_VOTE_MS = 5 * 60_000;

/** Share of the shorter motion's words the longer must contain. */
const WORDING_OVERLAP = 0.6;

/** "HH:MM:SS" or "MM:SS" → ms, or null. */
export function motionTimestampMs(stamp: string | undefined): number | null {
  if (!stamp) return null;
  const parts = stamp.trim().split(":").map((p) => Number(p));
  if (parts.length < 2 || parts.length > 3 || parts.some((n) => !Number.isFinite(n))) return null;
  const [h, m, s] = parts.length === 3 ? parts : [0, ...parts];
  return ((h * 60 + m) * 60 + s) * 1000;
}

const STOP_WORDS = new Set([
  "a", "an", "and", "as", "at", "be", "by", "for", "from", "i", "in", "including",
  "is", "it", "move", "moved", "motion", "of", "on", "or", "the", "to", "with",
]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length > 1 && !STOP_WORDS.has(w)),
  );
}

function wordingOverlaps(a: string, b: string): boolean {
  const wa = words(a);
  const wb = words(b);
  const smaller = Math.min(wa.size, wb.size);
  if (smaller === 0) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / smaller >= WORDING_OVERLAP;
}

/** Outcomes that cannot be two different votes. A copy with no vote result
 *  is compatible with anything — the merge fills it from the other. */
function sameOutcome(a: MinutesMotion, b: MinutesMotion): boolean {
  const va = a.voteResult;
  const vb = b.voteResult;
  if (!va || !vb) return true;
  return (
    va.result === vb.result &&
    va.votesFor === vb.votesFor &&
    va.votesAgainst === vb.votesAgainst &&
    (va.abstentions ?? 0) === (vb.abstentions ?? 0)
  );
}

export interface MotionPlace {
  /** The motions sit in a consent agenda's section block. */
  consent?: boolean;
}

export function isSameVote(a: MinutesMotion, b: MinutesMotion, place: MotionPlace = {}): boolean {
  if (!sameOutcome(a, b)) return false;
  const ta = motionTimestampMs(a.timestamp);
  const tb = motionTimestampMs(b.timestamp);
  const bothStamped = ta !== null && tb !== null;
  // With no vote on either side, time alone is not evidence of anything.
  const eitherVoted = !!a.voteResult || !!b.voteResult;
  if (bothStamped && eitherVoted && Math.abs(ta - tb) <= MOTION_SAME_VOTE_MS) return true;
  if (!wordingOverlaps(a.text, b.text)) return false;
  if (!bothStamped) return true;
  return !!place.consent && Math.abs(ta - tb) <= CONSENT_SAME_VOTE_MS;
}

/** The copy worth keeping: the one that carries more of the record. */
function completeness(m: MinutesMotion): number {
  return (
    (m.voteResult?.individualVotes?.length ?? 0) * 10 +
    (m.movedBy ? 5 : 0) +
    (m.secondedBy ? 5 : 0) +
    (m.timestamp ? 2 : 0) +
    (m.voteResult ? 2 : 0)
  );
}

/**
 * Drop repeats of the same vote, keeping the most complete copy in the place
 * of the first one reported. Missing fields on the kept copy are filled from
 * the dropped one, so no mover or timestamp is lost to the merge.
 */
export function uniqueMotions(
  motions: readonly MinutesMotion[],
  place: MotionPlace = {},
): MinutesMotion[] {
  const kept: MinutesMotion[] = [];
  for (const motion of motions) {
    const at = kept.findIndex((k) => isSameVote(k, motion, place));
    if (at < 0) {
      kept.push(motion);
      continue;
    }
    const existing = kept[at];
    const [winner, loser] =
      completeness(motion) > completeness(existing) ? [motion, existing] : [existing, motion];
    kept[at] = {
      ...winner,
      movedBy: winner.movedBy ?? loser.movedBy,
      secondedBy: winner.secondedBy ?? loser.secondedBy,
      timestamp: winner.timestamp ?? loser.timestamp,
      voteResult: winner.voteResult ?? loser.voteResult,
    };
  }
  return kept;
}
