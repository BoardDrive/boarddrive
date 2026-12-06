"use client";

/**
 * Keeps Next's client router cache honest after a write.
 *
 * `experimental.staleTimes.dynamic` (next.config.ts) lets the router reuse a
 * server-rendered payload for 30s, which is what makes repeat navigation
 * instant. The catch: every write in this app goes through a `/api/...` fetch,
 * never a server action, so Next never learns that the data behind those
 * cached payloads changed.
 *
 * That combination reads as lost work. The item editor seeds `useState` from
 * its server props, so re-opening an item you just edited inside the window
 * renders the PRE-EDIT text and the user's typing looks discarded. The same
 * applies to the agenda viewer's header and first section, and to the archive
 * list after a publish.
 *
 * Invalidating has to happen at write time, not on the stale page: by the time
 * that page mounts it has already frozen the stale props into state, and a
 * refresh then would not dislodge them. Invalidate at the source instead and
 * the next navigation re-fetches and mounts with correct props.
 *
 * One refresh is enough for the whole app. `router.refresh()` bumps Next's
 * GLOBAL segment-cache version and entries are evicted lazily as they are read
 * (see invalidateSegmentCacheEntries in next/dist/client/components/
 * segment-cache/cache.js), so a single call re-validates every cached route on
 * its next navigation — not just the one you are standing on.
 *
 * Calls are coalesced because a single user action can fan out into many
 * writes (reordering a section saves every item it moved), and the item editor
 * autosaves on a 1s idle timer: without a window, each one would cost a server
 * re-render of the page being edited.
 *
 * The window is deliberately short. It only has to outlast a burst, and every
 * millisecond it waits is a millisecond in which navigating would still read
 * the pre-write payload. <TenantDataFreshness /> also flushes it on navigation
 * intent, so the common "save, then click through" path does not wait it out.
 */

/**
 * Coalescing window. Long enough to collapse one user action's fan-out of
 * writes, short enough that a human cannot outrun it between a save and a
 * click — and navigation intent flushes it early regardless.
 */
export const MUTATION_REFRESH_DEBOUNCE_MS = 500;

/** HTTP methods that change tenant data. GET/HEAD/OPTIONS leave the cache valid. */
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function isWriteMethod(method: string | undefined): boolean {
  // fetch() defaults to GET when no method is given.
  if (!method) return false;
  return WRITE_METHODS.has(method.toUpperCase());
}

let refresher: (() => void) | null = null;
let pendingRefresh = false;
/**
 * Whether the pending invalidation wants a clock of its own.
 *
 * A deferred mark (see `defer` below) sets `pendingRefresh` without arming the
 * debounce, so it rides the navigation flush instead. This flag is what keeps
 * `setCacheRefresher` from mistaking that state — pending, no timer — for a
 * mutation whose window elapsed while no router was registered.
 */
let armed = false;
let timer: ReturnType<typeof setTimeout> | null = null;
// Set on every mutation, independent of the debounce/refresher above — a
// module-level cache (e.g. the nav bar's sidebar-feed cache) can compare its
// own fetchedAt against this to tell "cached before the last write" apart
// from "cached after", without keeping its own mutation-tracking state.
let lastMutationAt = 0;

/**
 * Register the app's `router.refresh`. Mounted once by <TenantDataFreshness />.
 * Passing null (on unmount) drops the reference but KEEPS any pending flag, so
 * a mutation that lands mid-teardown still invalidates once a router returns.
 */
export function setCacheRefresher(fn: (() => void) | null): void {
  refresher = fn;
  if (fn && pendingRefresh && armed && timer === null) flushTenantDataRefresh();
}

function flushTenantDataRefresh(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  if (!pendingRefresh) return;
  // No router yet — stay dirty and flush when one registers.
  if (!refresher) return;
  pendingRefresh = false;
  armed = false;
  refresher();
}

/**
 * Record that a write succeeded, and schedule one cache invalidation.
 * Safe to call on every write: repeated calls inside the window collapse into
 * a single refresh.
 *
 * `defer` marks the cache dirty WITHOUT starting that clock, for a write made
 * from a page that renders none of its own content on the server. The agenda
 * and item editors are both static client shells fed by `/edit-data`, so a
 * refresh while you are standing on one re-renders the app chrome and nothing
 * else — pure cost, and the item editor pays it once per typing pause because
 * it autosaves. The invalidation is still owed to every OTHER route, so the
 * flag stays set and <TenantDataFreshness /> fires it on the way out (link
 * press, back button, tab hidden). Nothing is dropped; it is only paid when
 * leaving, which is the first moment it can matter.
 */
export function markTenantDataMutated(options?: { defer?: boolean }): void {
  lastMutationAt = Date.now();
  pendingRefresh = true;
  if (options?.defer) return;
  armed = true;
  if (timer !== null) clearTimeout(timer);
  timer = setTimeout(flushTenantDataRefresh, MUTATION_REFRESH_DEBOUNCE_MS);
}

/** Timestamp (ms epoch) of the most recent tenant-data write this session, or 0 if none yet. */
export function getLastTenantDataMutationAt(): number {
  return lastMutationAt;
}

/** Invalidate now instead of waiting out the debounce (used when leaving the page). */
export function flushTenantDataMutations(): void {
  flushTenantDataRefresh();
}

/** Whether a write is still waiting to invalidate the router cache. */
export function hasPendingTenantDataRefresh(): boolean {
  return pendingRefresh;
}

/** Test seam — drops the registered router and any pending invalidation. */
export function resetTenantDataFreshness(): void {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  pendingRefresh = false;
  armed = false;
  refresher = null;
  lastMutationAt = 0;
}

/**
 * The router-cache invalidation above only helps a page that mounts AFTER
 * the write lands — by design (see the module doc), it can't reach into one
 * that is already mounted with state already frozen from its own props. This
 * is the other half, for the one case that actually happens today: the
 * Quality Review panel writes to an item's field while that item's own
 * editor may be open right beside it (panel and editor are siblings, not
 * parent/child, so there is no prop path between them).
 *
 * A dispatched event rather than a shared store, because there is exactly
 * one consumer (ItemEditLoader) and it only ever asks "was MY item just
 * changed elsewhere?" — not "what changed", which the general write log
 * above already answers for every other case.
 */
export const ITEM_UPDATED_EXTERNALLY_EVENT = "boarddrive:item-updated-externally";

export function dispatchItemUpdatedExternally(itemId: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(ITEM_UPDATED_EXTERNALLY_EVENT, { detail: { itemId } })
  );
}
