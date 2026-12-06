"use client";

import type { BoardMember, MotionResult, Vote } from "@/components/motion-vote-grid";

/**
 * Starts Minutes Mode's one data request BEFORE its editor chunk has finished
 * downloading.
 *
 * The panel is lazy (~373 kB of TipTap/ProseMirror/Radix), and its fetch used
 * to live in its own mount effect — so nothing was in flight for the ~400ms
 * the chunk took to arrive, and only then did the network work begin. The two
 * are independent, so they should overlap: the viewer calls `prefetch…` the
 * moment the button is pressed, the chunk downloads alongside it, and by the
 * time the panel mounts the data is usually already there.
 *
 * Deliberately its own module rather than part of `./index` — `@/ee/client`
 * re-exports this directly, and routing it through the panel's module would
 * pull the whole editor into any bundle that merely wanted to warm the cache,
 * which is exactly the cost the lazy import exists to avoid.
 *
 * The slot also collapses duplicate callers into one request: React StrictMode
 * invokes mount effects twice in development, which otherwise made this six
 * concurrent requests instead of three and left them contending with each
 * other for the dev server.
 */

/** One item's saved minutes row, as the API returns it. */
export interface ItemMinutesRow {
  agendaItemId: string;
  notes: string | null;
  motionText: string | null;
  motionByUserId: string | null;
  secondedByUserId: string | null;
  votes: Record<string, Vote> | null;
  motionResult: MotionResult | null;
  votedAt: string | null;
  /** Item rows only. */
  skipped?: boolean;
}

/** Mirrors ItemMinutesRow — sections carry the same shape, keyed by section. */
export interface SectionMinutesRow extends Omit<ItemMinutesRow, "agendaItemId"> {
  sectionId: string;
}

export interface MinutesModeData {
  itemMinutes: ItemMinutesRow[];
  sectionMinutes: SectionMinutesRow[];
  members: BoardMember[];
  votesLastMemberId: string | null;
  /** ★ rotation, keyed by section/item star key — see @/lib/motion-star. */
  assignments: Record<string, string>;
  /** True when the district starts minutes from the agenda text rather than empty. */
  seedFromAgenda: boolean;
  /** Committee meeting: no motion or roll-call fields, the notes carry them. */
  motionsInNotes: boolean;
}

/**
 * What a failed load resolves to.
 *
 * The panel opens empty rather than not at all: a secretary who has lost the
 * network mid-meeting still needs somewhere to type, and every field here is
 * something they are about to overwrite anyway. Matches what the three
 * separate fetches each fell back to individually.
 */
const EMPTY: MinutesModeData = {
  itemMinutes: [],
  sectionMinutes: [],
  members: [],
  votesLastMemberId: null,
  assignments: {},
  seedFromAgenda: false,
  motionsInNotes: false,
};

let slot: { key: string; promise: Promise<MinutesModeData> } | null = null;

function keyFor(prefix: string, meetingId: string): string {
  return `${prefix}|${meetingId}`;
}

/**
 * Begin (or join) the load for this meeting. Safe to call repeatedly — every
 * caller for the same meeting gets the same in-flight promise.
 */
export function prefetchMinutesMode(prefix: string, meetingId: string): Promise<MinutesModeData> {
  const key = keyFor(prefix, meetingId);
  if (slot?.key === key) return slot.promise;

  const promise = fetch(`${prefix}/api/meetings/${meetingId}/minutes-mode`)
    .then((r) => (r.ok ? (r.json() as Promise<MinutesModeData>) : EMPTY))
    .catch(() => EMPTY)
    .then((data) => {
      // A failed load must not be what every later open reads. Drop the slot
      // so reopening retries instead of replaying the empty result.
      if (data === EMPTY && slot?.key === key) slot = null;
      return data;
    });

  slot = { key, promise };
  return promise;
}

/**
 * Drop the cached load. The viewer calls this when Minutes Mode closes, so the
 * next open reads the server again rather than replaying a snapshot taken
 * before this session's own edits were saved.
 */
export function clearMinutesModePrefetch(): void {
  slot = null;
}
