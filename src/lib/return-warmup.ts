/**
 * Decisions behind <ReturnWarmup />: when a returning user is worth warming
 * for, and which links on screen to prefetch again when they are.
 *
 * The problem it answers: after a few idle minutes the first click is slow,
 * and it is slow before anything even appears. Several things have gone cold
 * at once — the serverless instance, the district's Neon compute (it suspends
 * when idle), the pooled DB connections (closed after 10s idle, see
 * tenant-db.ts), and the router's prefetched payloads (stale after five
 * minutes). With those stale, the click waits on the cold server with only the
 * top progress bar to show for it, so it reads as "nothing happened".
 *
 * The fix is to start that work on the first sign the user is back — the tab
 * becoming visible, window focus, a mouse move — which lands a second or more
 * before their click does. Next re-prefetches visible links only when its
 * cache is explicitly invalidated, never merely because an entry went stale,
 * so the component asks for them again itself.
 *
 * Pure on purpose (no DOM, no fetch) so it runs under the node vitest env.
 */

/**
 * How long without any sign of the user before their return counts as one.
 *
 * Shorter than every coldness it is paying for except the pooled connection,
 * which is gone after 10s either way — reopening that alone is not worth a
 * request per pause. Also the minimum spacing between two warm-ups, so an
 * active user never costs more than one tiny request a minute.
 */
export const RETURN_WARMUP_IDLE_MS = 60_000;

/**
 * API routes warmed with a HEAD request (answered by `warmHead`,
 * src/lib/warm-head.ts) on each return, beside the GET to `/api/warm`.
 *
 * Why these: Next splits the app across several Vercel functions that go cold
 * independently, and `/api/warm` boots only the one it lives in. The
 * cold-start log (Dec 2026) showed a returning user's first requests —
 * public config, the sidebar, the agenda and item editors' data, settings —
 * each booting its own fresh instance while an idle, already-booted instance
 * sat unused elsewhere. Warming the route itself boots whichever function
 * serves it, whatever the grouping.
 *
 * Dynamic segments take the placeholder `warm`; the HEAD handler never reads
 * them. Every path here must resolve to a route file that exports `HEAD`, or
 * Next runs its GET instead (asserted by return-warmup.test.ts).
 */
export const WARM_HEAD_PATHS = [
  "/api/config/public",
  "/api/meetings/sidebar",
  "/api/meetings/warm/edit-data",
  "/api/meetings/warm/items/warm/edit-data",
  "/api/settings",
] as const;

/**
 * Most links re-prefetched per return. Each is one RSC request for a route's
 * shell; the sidebar and the top of the page come first in DOM order, which is
 * where the next click almost always is.
 */
const RETURN_WARMUP_MAX_LINKS = 12;

/**
 * Tracks the last sign of presence and answers, on each new one, whether this
 * is a return worth warming for.
 *
 * One timestamp covers both cases: while the tab is hidden no events arrive,
 * so the gap is the time away; while it sits visible but untouched, the gap is
 * the time idle.
 */
export function createReturnTracker(start: number, idleMs = RETURN_WARMUP_IDLE_MS) {
  let lastSeenAt = start;
  let lastWarmAt = Number.NEGATIVE_INFINITY;
  return {
    /** Record presence at `now`; true when the caller should warm now. */
    seen(now: number): boolean {
      const returning = now - lastSeenAt >= idleMs && now - lastWarmAt >= idleMs;
      lastSeenAt = now;
      if (returning) lastWarmAt = now;
      return returning;
    },
  };
}

/**
 * Path segments that must never be prefetched. API routes are not pages; the
 * sign-in pages (auth/link, auth/redirect, login, signup) do their work on
 * render, and a prefetch is a render. A scanned <a> is not necessarily a
 * <Link> Next would have prefetched on its own, so this list is the guard.
 */
const NEVER_WARM_SEGMENTS = new Set(["api", "auth", "login", "signup", "logout"]);

/**
 * From the hrefs of visible links (DOM order), pick the in-app pages to
 * prefetch: same-origin paths only, query kept, hash dropped, duplicates and
 * the current page removed, capped at `max`.
 */
export function selectWarmHrefs(
  hrefs: readonly string[],
  currentPath: string,
  max = RETURN_WARMUP_MAX_LINKS,
): string[] {
  const picked: string[] = [];
  const seen = new Set<string>([stripTrailingSlash(currentPath)]);
  for (const raw of hrefs) {
    if (picked.length >= max) break;
    // Same-origin, in-app hrefs only; "//host" is another origin.
    if (!raw.startsWith("/") || raw.startsWith("//")) continue;
    const href = raw.split("#")[0];
    const path = stripTrailingSlash(href.split("?")[0]);
    if (path.split("/").some((segment) => NEVER_WARM_SEGMENTS.has(segment))) continue;
    const key = href.includes("?") ? `${path}?${href.split("?")[1]}` : path;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(key);
  }
  return picked;
}

function stripTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path;
}
