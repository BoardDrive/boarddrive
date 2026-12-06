"use client";

/**
 * Meeting dates the browser has already been told, keyed by meeting id.
 *
 * The sidebar needs one field about the meeting you are editing: its date,
 * which decides whether its shortcut sits under Dashboard (upcoming) or
 * Archive (past). It was fetching that field from
 * `/api/meetings/[id]?fields=date` on every meeting change — a serverless
 * invocation, an auth resolve and a tenant-DB read, to learn a value the
 * `/edit-data` response for the very same navigation already carried.
 *
 * So the editors' prefetch caches write it here as it arrives. On a warm
 * navigation — which is the common one; the dashboard, the sidebar and every
 * hover warm `/edit-data` ahead of the click — the date is in memory before
 * the nav asks, and the request never happens. On a cold one the nav still
 * falls back to the fetch.
 *
 * Deliberately NOT the editors' payload cache: those are consume-once and
 * TTL-bounded so a stale agenda can never be hydrated from, while this is one
 * immutable-until-edited field that the nav may ask for long after. Writers
 * keep it honest — the agenda editor republishes the date when a user changes
 * it — and a wrong answer costs a shortcut rendered under the wrong heading,
 * not stale content.
 */

const dates = new Map<string, string>();

/** Record the date of a meeting whose data the browser just received. */
export function rememberMeetingDate(id: string, date: string | undefined | null): void {
  if (!id || !date) return;
  dates.set(id, date);
}

/** The date this session already knows for a meeting, or null to go and ask. */
export function knownMeetingDate(id: string): string | null {
  return dates.get(id) ?? null;
}

/** Test seam. */
export function resetKnownMeetingDates(): void {
  dates.clear();
}
