"use client";

import { useCallback } from "react";
import { useRouter } from "next/navigation";
import type { AgendaItem, MeetingStatus } from "@/lib/types";
import { fetchDataWithTimeout, type LoadResult } from "@/lib/fetch-with-timeout";
import { takeEarlyEditorFetch } from "@/lib/early-editor-fetch";
import { rememberMeetingDate } from "@/lib/known-meeting-dates";
import type { QuickNavSection } from "@/app/(app)/meetings/[id]/items/agenda-quick-nav";
import { itemEditorChunk } from "@/app/(app)/meetings/[id]/items/[itemId]/item-editor-chunk";

/**
 * Hover-warmed cache for the item editor's data.
 *
 * Sibling of use-meeting-edit-prefetch.ts (same shape, same reasoning) for the
 * item editor: /meetings/[id]/items/[itemId] used to server-render via
 * getMeetingById plus a creator-name lookup on every open, so this cache lets
 * a hover on an agenda item pre-fetch that same data and hydrate instantly on
 * click.
 *
 * Module-level (not useRef) so it survives the agenda editor → item editor
 * navigation that unmounts the editor. Entries are consume-once and
 * TTL-bounded so a stale item can never outlive the brief hover → click
 * window — after the loader reads it, or after TTL, the next visit re-fetches
 * fresh.
 */
const TTL_MS = 30_000;

export type ItemEditPayload = {
  meetingId: string;
  meetingTitle: string;
  meetingDate: string;
  meetingTime: string;
  meetingStatus: MeetingStatus;
  sectionId: string;
  sectionIsPrivate: boolean;
  sections: { id: string; title: string }[];
  quickNavSections: QuickNavSection[];
  qualityReviewAvailable: boolean;
  item: AgendaItem;
  createdByName: string;
  createdByImage: string | null;
  aiItemSummaryEnabled: boolean;
  aiTargetedReviewEnabled: boolean;
  aiReviewWritingEnabled: boolean;
  googleDriveConfigured: boolean;
  drivePickerConfig: { pickerApiKey: string; appId: string } | null;
  tenantId: string | null;
  fileWritesTo: "hosted" | "drive";
  hostedStorageConfigured: boolean;
  driveUploadsEnabled: boolean;
};

const cache = new Map<string, { data: ItemEditPayload; at: number }>();
const inflight = new Map<string, Promise<LoadResult<ItemEditPayload>>>();
// Bumped by clearItemEditCache(). A request that was already in flight when
// the cache was dropped carries the old epoch and is not allowed to write its
// answer back — it was asked before whatever invalidated the cache happened.
let epoch = 0;

/** Start a single request for one item, cache it, and resolve with the result. */
function startFetch(
  prefix: string,
  meetingId: string,
  itemId: string,
): Promise<LoadResult<ItemEditPayload>> {
  const startedAt = epoch;
  const url = `${prefix}/api/meetings/${meetingId}/items/${itemId}/edit-data`;
  // On a direct load the document already sent this request, before any of
  // this code had arrived (see @/lib/early-editor-fetch). Take that one over.
  const early = takeEarlyEditorFetch<ItemEditPayload>(url);
  const promise = (async () => {
    const result = early
      ? ((await early.result) ?? (await fetchDataWithTimeout<ItemEditPayload>(url)))
      : await fetchDataWithTimeout<ItemEditPayload>(url);
    if (result.ok && startedAt === epoch) {
      cache.set(itemId, { data: result.data, at: Date.now() });
    }
    // Outside the epoch guard: the meeting's date is true whether or not this
    // item's payload is still wanted. See @/lib/known-meeting-dates.
    if (result.ok) rememberMeetingDate(meetingId, result.data.meetingDate);
    return result;
  })().finally(() => {
    inflight.delete(itemId);
  });
  inflight.set(itemId, promise);
  return promise;
}

/** Warm the cache on hover (fire-and-forget). */
export function prefetchItemEditData(prefix: string, meetingId: string, itemId: string): void {
  if (inflight.has(itemId)) return;
  const fresh = cache.get(itemId);
  if (fresh && Date.now() - fresh.at < TTL_MS) return;
  void startFetch(prefix, meetingId, itemId);
}

/**
 * Read a fresh-enough prefetched payload WITHOUT removing it.
 *
 * Pure on purpose: the loader reads this inside a useState lazy initializer,
 * which React StrictMode double-invokes in development. A destructive read
 * there hands the payload to the first (discarded) invocation and null to the
 * one that sticks — so the warm path silently re-fetched and showed the
 * skeleton. Callers enforce consume-once by calling consumeItemEditData from
 * an effect once mounted.
 */
export function peekItemEditData(itemId: string): ItemEditPayload | null {
  const entry = cache.get(itemId);
  if (!entry) return null;
  if (Date.now() - entry.at >= TTL_MS) return null;
  return entry.data;
}

/**
 * Drop a payload after the loader has hydrated from it, so a later visit
 * within the TTL re-fetches fresh instead of reusing pre-edit data.
 * Idempotent — safe under StrictMode's double-run of mount effects.
 */
export function consumeItemEditData(itemId: string): void {
  cache.delete(itemId);
}

/**
 * Drop every prefetched payload, for a change that alters the meeting rather
 * than one item — adding an item, most of all.
 *
 * Each payload carries the whole meeting's outline, so a sibling prefetched
 * before the add holds a list without the new item in it. Hydrating from that
 * would show the quick view an outline missing the row the user just created,
 * for as long as the TTL had left to run.
 */
export function clearItemEditCache(): void {
  cache.clear();
  epoch++;
}

/**
 * Loader path: reuse the in-flight hover prefetch for this item if one is
 * running, otherwise fetch cold. Joining the prefetch's promise (instead of
 * starting a parallel fetch) collapses the hover-vs-mount race to a single
 * /edit-data request.
 */
export async function fetchItemEditData(
  prefix: string,
  meetingId: string,
  itemId: string,
): Promise<LoadResult<ItemEditPayload>> {
  const pending = inflight.get(itemId);
  if (pending) return pending;
  return startFetch(prefix, meetingId, itemId);
}

/**
 * Warm EVERYTHING a click on an agenda item will need: the route payload and the
 * /edit-data JSON.
 */
export function useItemEditWarmup(prefix: string) {
  const router = useRouter();
  return useCallback(
    (meetingId: string, itemId: string) => {
      router.prefetch(`${prefix}/meetings/${meetingId}/items/${itemId}`);
      prefetchItemEditData(prefix, meetingId, itemId);
      // The route prefetch no longer carries the editor itself (see
      // item-editor-chunk), so warm its code too.
      void itemEditorChunk.load().catch(() => {});
    },
    [router, prefix],
  );
}

/**
 * Props that warm the item editor from any pointer or keyboard affordance.
 *
 * pointerdown matters as much as pointerenter: a touch tap fires no hover at
 * all, and a fast mouse click can land before the hover prefetch resolves.
 * Warming again on the way down costs nothing (prefetchItemEditData de-dupes
 * in-flight and fresh entries) and gives the click a head start.
 */
export function itemEditWarmupProps(
  warm: (meetingId: string, itemId: string) => void,
  meetingId: string,
  itemId: string,
) {
  return {
    onPointerEnter: () => warm(meetingId, itemId),
    onPointerDown: () => warm(meetingId, itemId),
    onFocus: () => warm(meetingId, itemId),
  };
}
