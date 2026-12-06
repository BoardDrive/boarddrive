"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { Meeting } from "@/lib/types";
import type { MinutesStatus } from "@/lib/minutes-status";
import type { ToolsVisibilityConfig } from "@/lib/tools-config";
import { fetchDataWithTimeout, type LoadResult } from "@/lib/fetch-with-timeout";
import { takeEarlyEditorFetch } from "@/lib/early-editor-fetch";
import { rememberMeetingDate } from "@/lib/known-meeting-dates";
import { getLastTenantDataMutationAt } from "@/lib/tenant-data-freshness";
import { meetingBuilderChunk } from "@/app/(app)/meetings/[id]/edit/meeting-builder-chunk";

/**
 * Hover-warmed cache for the agenda editor's data.
 *
 * The edit route used to server-render its meeting via getMeetingById, so the
 * DB round-trip happened on every click and always showed the skeleton. This
 * cache lets a hover on a dashboard Edit affordance pre-fetch that same data so
 * the editor can hydrate instantly on click.
 *
 * Module-level (not useRef) so it survives the dashboard → editor navigation
 * that unmounts the dashboard. Entries are consume-once and TTL-bounded so a
 * stale meeting can never outlive the brief hover → click window — after the
 * editor reads it, or after TTL, the next visit re-fetches fresh.
 */
const TTL_MS = 30_000;

export type MeetingEditPayload = {
  meeting: Meeting;
  minutesStatus: MinutesStatus | null;
  /** Tools-menu visibility flags, resolved server-side with the meeting. */
  toolsConfig: ToolsVisibilityConfig;
  /**
   * Whether the edge-tab rail may show AI Review — capability + role + an
   * existing review. Defaults false when an older cached payload omits it.
   */
  qualityReviewAvailable?: boolean;
};

// `startedAt` is when the request went out, not when it answered: a write that
// landed while it was in flight may or may not be in the answer, so only a
// write strictly before the request began is known to be reflected in it.
const cache = new Map<string, { data: MeetingEditPayload; at: number; startedAt: number }>();
const inflight = new Map<
  string,
  { promise: Promise<LoadResult<MeetingEditPayload>>; startedAt: number }
>();

/** A write this session that the request begun at `startedAt` may not reflect. */
function writtenSince(startedAt: number): boolean {
  return getLastTenantDataMutationAt() >= startedAt;
}

/** Start a single request for one meeting, cache it, and resolve with the result. */
function startFetch(prefix: string, id: string): Promise<LoadResult<MeetingEditPayload>> {
  // A write is recorded when its response arrives, so any write on record now
  // finished before this request leaves and will be in its answer. Starting
  // one tick past it says so: without this, a request sent in the same
  // millisecond as the save it follows (leaving the item editor does exactly
  // that) would be thrown away by the `>=` in writtenSince.
  const url = `${prefix}/api/meetings/${id}/edit-data`;
  // On a direct load the document already sent this request, before any of
  // this code had arrived (see @/lib/early-editor-fetch). Take that one over.
  const early = takeEarlyEditorFetch<MeetingEditPayload>(url);
  const startedAt = early?.startedAt ?? Math.max(Date.now(), getLastTenantDataMutationAt() + 1);
  const promise = (async () => {
    // No await ahead of the fetch when there is nothing to take over: the
    // request leaves in the same tick it was asked for.
    const result = early
      ? ((await early.result) ?? (await fetchDataWithTimeout<MeetingEditPayload>(url)))
      : await fetchDataWithTimeout<MeetingEditPayload>(url);
    if (result.ok) {
      cache.set(id, { data: result.data, at: Date.now(), startedAt });
      // Outlives the consume-once entry above so the sidebar can bucket this
      // meeting without a lookup of its own. See @/lib/known-meeting-dates.
      rememberMeetingDate(id, result.data.meeting.date);
    }
    return result;
  })().finally(() => {
    // Only if still the current request: a newer one may have replaced it.
    if (inflight.get(id)?.promise === promise) inflight.delete(id);
  });
  inflight.set(id, { promise, startedAt });
  return promise;
}

/**
 * The request already running for this meeting, unless a write has landed
 * since it was sent. Joining one that predates a write would hand back the
 * agenda as it was before the write.
 */
function currentRequest(id: string): Promise<LoadResult<MeetingEditPayload>> | null {
  const running = inflight.get(id);
  if (!running || writtenSince(running.startedAt)) return null;
  return running.promise;
}

/** Warm the cache on hover (fire-and-forget). */
export function prefetchMeetingEditData(prefix: string, id: string): void {
  if (currentRequest(id)) return;
  if (peekMeetingEditData(id)) return;
  void startFetch(prefix, id);
}

/**
 * Read a fresh-enough prefetched payload WITHOUT removing it.
 *
 * Pure on purpose: the editor reads this inside a useState lazy initializer,
 * which React StrictMode double-invokes in development. A destructive read
 * there hands the payload to the first (discarded) invocation and null to the
 * one that sticks — so the warm path silently re-fetched and showed the
 * skeleton. Callers enforce consume-once by calling consumeMeetingEditData
 * from an effect once mounted.
 */
export function peekMeetingEditData(id: string): MeetingEditPayload | null {
  const entry = cache.get(id);
  if (!entry) return null;
  if (Date.now() - entry.at >= TTL_MS) return null;
  // Any write since this was requested may have changed the agenda — moving an
  // item to another section, most of all, which happens on the item editor
  // and is followed straight by a return to this editor. Writes are recorded
  // by every createApi request, so the cache cannot outlive one. `>=`: a write
  // in the same millisecond is not provably reflected in the answer.
  if (writtenSince(entry.startedAt)) {
    cache.delete(id);
    return null;
  }
  return entry.data;
}

/**
 * Drop a payload after the editor has hydrated from it, so a later visit
 * within the TTL re-fetches fresh instead of reusing pre-edit data.
 * Idempotent — safe under StrictMode's double-run of mount effects.
 */
export function consumeMeetingEditData(id: string): void {
  cache.delete(id);
}

/**
 * Loader path: reuse the in-flight hover prefetch for this meeting if one is
 * running, otherwise fetch cold. Joining the prefetch's promise (instead of
 * starting a parallel fetch) collapses the hover-vs-mount race to a single
 * /edit-data request.
 */
export async function fetchMeetingEditData(
  prefix: string,
  id: string,
): Promise<LoadResult<MeetingEditPayload>> {
  const result = await (currentRequest(id) ?? startFetch(prefix, id));
  // The loader is hydrating from this answer, so it is spent. startFetch
  // cached it on resolve, which is AFTER the loader's mount-time
  // consumeMeetingEditData ran — left in place it would hand the editor's own
  // pre-edit payload to the next visit within the TTL.
  if (result.ok) cache.delete(id);
  return result;
}

/**
 * Warm EVERYTHING a click on an "edit this agenda" affordance will need:
 * the route payload and the /edit-data JSON.
 *
 * Every entry point into the editor (dashboard tiles, the sidebar's meeting
 * dates, archive tiles) calls this one function. They used to hand-roll the
 * same two calls inline and drifted — some warmed on hover only, which left
 * touch devices (no hover event exists) permanently on the cold path.
 */
export function useAgendaEditWarmup(prefix: string) {
  const router = useRouter();
  return useCallback(
    (id: string) => {
      router.prefetch(`${prefix}/meetings/${id}/edit`);
      prefetchMeetingEditData(prefix, id);
      // The route prefetch no longer carries the editor itself (see
      // meeting-builder-chunk), so warm its code too.
      void meetingBuilderChunk.load().catch(() => {});
    },
    [router, prefix],
  );
}

/**
 * Props that warm the editor from any pointer or keyboard affordance.
 *
 * pointerdown matters as much as pointerenter: a touch tap fires no hover at
 * all, and a fast mouse click can land before the hover prefetch resolves.
 * Warming again on the way down costs nothing (prefetchMeetingEditData
 * de-dupes in-flight and fresh entries) and gives the click a head start.
 */
export function agendaEditWarmupProps(warm: (id: string) => void, id: string) {
  return {
    onPointerEnter: () => warm(id),
    onPointerDown: () => warm(id),
    onFocus: () => warm(id),
  };
}
