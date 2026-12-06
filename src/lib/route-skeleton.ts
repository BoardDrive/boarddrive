/**
 * Routes that used to render a layout-matched skeleton via loading.tsx.
 *
 * There are no loading.tsx files in this app, and a new one should not return
 * null. A loading.tsx is a Suspense boundary: on a client navigation Next
 * swaps its fallback in for the page at once, so a null one blanked the
 * content area — every sidebar click showed an empty page under the progress
 * bar until the next page's server render landed, and the meeting viewer
 * flashed a fully white screen. With no boundary, Next keeps the page you
 * came from on screen until the new one is ready, which is what those null
 * files were meant to do. Cold document loads are covered by the root
 * layout's boot loader; client-shell pages (the editors) by DelayedLoader.
 * `loading-boundaries.test.ts` enforces it.
 */

const RESERVED_SEGMENTS = new Set([
  "_next",
  "api",
  "admin",
  "login",
  "signup",
  "not-found",
  "suspended",
  "favicon.ico",
  "icon.svg",
  "dashboard",
  "platform",
  "meetings",
  "archive",
  "change-password",
  "contribute",
  "auth",
  "settings",
]);

export type RouteSkeletonKind =
  | "dashboard"
  | "archive"
  | "agenda-edit"
  | "item-edit"
  | "minutes-edit";

/** Strip tenant slug prefix so `/acme/meetings/1` → `/meetings/1`. */
export function normalizeAppPath(pathname: string): string {
  const path = pathname.split("?")[0].replace(/\/$/, "") || "/";
  const segments = path.split("/").filter(Boolean);
  if (segments.length >= 2 && !RESERVED_SEGMENTS.has(segments[0])) {
    return "/" + segments.slice(1).join("/");
  }
  return path;
}

export function normalizePathForCompare(pathname: string): string {
  return normalizeAppPath(pathname).replace(/\/$/, "") || "/";
}

export function getRouteSkeletonKind(pathname: string): RouteSkeletonKind | null {
  const p = normalizeAppPath(pathname);
  if (p === "/dashboard") return "dashboard";
  if (p === "/archive") return "archive";
  if (/^\/meetings\/[^/]+\/edit$/.test(p)) return "agenda-edit";
  if (/^\/meetings\/[^/]+\/items\/[^/]+$/.test(p)) return "item-edit";
  if (/^\/meetings\/[^/]+\/minutes-review$/.test(p)) return "minutes-edit";
  return null;
}

export function routeHasSkeleton(pathname: string): boolean {
  return getRouteSkeletonKind(pathname) !== null;
}

/**
 * Routes that used to cover navigation with a full-page skeleton overlay.
 * They now keep the top progress bar running until ContentReveal (or
 * signalRoutePageReady) fires — so the bar starts on click and only finishes
 * when real page content has mounted.
 */
export function progressWaitsForContent(pathname: string): boolean {
  return routeHasSkeleton(pathname);
}

/**
 * Routes whose page renders nothing from the server.
 *
 * Both editors are static client shells (`page.tsx` is "use client" and does
 * no server work) hydrated from `/edit-data`. Nothing they show comes out of
 * the router cache, so revalidating that cache on the way to one buys nothing
 * — the pending invalidation is simply still owed to whatever route the user
 * opens next. Used by <TenantDataFreshness /> to decide when a navigation is
 * worth flushing on.
 */
export function routeRendersNoServerData(pathname: string): boolean {
  const kind = getRouteSkeletonKind(pathname);
  return kind === "agenda-edit" || kind === "item-edit";
}

/**
 * Should the top progress bar wait for `awaitPath` to report ready?
 *
 * Not when that page is the one on screen AND it has already reported ready:
 * the signal fires once, on mount, so waiting for it again only holds the bar
 * until its safety timeout. That happens when the bar starts late — a dashboard
 * tile starts it through a lazily loaded module, and on a phone the editor can
 * be on screen (from a prefetched payload) before that module arrives.
 */
export function progressShouldAwait(
  awaitPath: string,
  readyPath: string | null,
  currentPath: string
): boolean {
  const target = normalizePathForCompare(awaitPath);
  return !(readyPath === target && normalizePathForCompare(currentPath) === target);
}

export const ROUTE_SKELETON_EVENT = "boarddrive:route-skeleton";

/** Fired when a ContentReveal wrapper mounts — signals real page is loading. */
export const CONTENT_REVEAL_READY_EVENT = "boarddrive:content-reveal-ready";

/** Fired when hidden content fade-in finishes — overlay removes in the same frame. */
export const ROUTE_REVEAL_COMPLETE_EVENT = "boarddrive:route-reveal-complete";

export function dispatchContentRevealReady(pathname: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(CONTENT_REVEAL_READY_EVENT, { detail: { pathname } })
  );
}

export function dispatchRouteRevealComplete() {
  if (typeof window === "undefined") return;
  const pathname = window.location.pathname;
  window.dispatchEvent(
    new CustomEvent(ROUTE_REVEAL_COMPLETE_EVENT, { detail: { pathname } })
  );
}

/**
 * Client pages that do not wrap in ContentReveal (or mount it only after a
 * fetch) must call this on mount so a skeleton overlay from client nav can lift.
 */
export function signalRoutePageReady(pathname: string) {
  if (typeof window === "undefined") return;
  dispatchContentRevealReady(pathname);
  if (isRouteOverlayActive() || isRouteAwaitingReveal()) {
    dispatchRouteRevealComplete();
  }
}

export function setRouteOverlayActive(active: boolean) {
  const main = document.getElementById("main-content");
  if (!main) return;
  if (active) main.dataset.routeOverlay = "active";
  else delete main.dataset.routeOverlay;
}

/** Keeps loading.tsx hidden under the opaque skeleton overlay. */
export function setRouteAwaitingReveal(awaiting: boolean) {
  const main = document.getElementById("main-content");
  if (!main) return;
  if (awaiting) main.dataset.routeAwaitingReveal = "true";
  else delete main.dataset.routeAwaitingReveal;
}

/** Prevents main margin-left from animating during the handoff (avoids skeleton slide). */
export function setRouteTransitionLock(locked: boolean) {
  const main = document.getElementById("main-content");
  if (!main) return;
  if (locked) main.dataset.routeTransitionLock = "true";
  else delete main.dataset.routeTransitionLock;
}

/** Body-level flag for stronger stale-page suppression during client navigation. */
export function setRouteTransitionActive(active: boolean) {
  if (typeof document === "undefined") return;
  if (active) document.body.dataset.routeTransition = "active";
  else delete document.body.dataset.routeTransition;
}

/** Hide stale route content visually — does not block in-flight link clicks. */
export function hideStaleRoutePage() {
  setRouteOverlayActive(true);
  setRouteAwaitingReveal(true);
  setRouteTransitionLock(true);
  setRouteTransitionActive(true);
}

export function isRouteOverlayActive(): boolean {
  if (typeof document === "undefined") return false;
  return document.getElementById("main-content")?.dataset.routeOverlay === "active";
}

export function isRouteAwaitingReveal(): boolean {
  if (typeof document === "undefined") return false;
  return document.getElementById("main-content")?.dataset.routeAwaitingReveal === "true";
}

export function dispatchRouteSkeletonStart(href: string) {
  if (typeof window === "undefined") return;
  const path = href.split("?")[0];
  // Overlay skeletons are retired for client nav — kick the top progress bar
  // instead. Kept under this name so call sites (dashboard tiles, archive)
  // stay stable. Dynamic import avoids pulling progress-bar into the root
  // layout's server import graph via this module.
  if (!progressWaitsForContent(path)) return;
  void import("@/lib/progress-bar").then(({ startProgress }) => {
    startProgress({ awaitContentFor: path });
  });
}

export type RouteOverlayInset = { top: number; left: number };

/** Snapshot content-area origin so the skeleton doesn't jump when sidebar width updates mid-nav. */
export function snapshotRouteOverlayInset(): RouteOverlayInset {
  if (typeof window === "undefined") return { top: 0, left: 0 };
  const isDesktop = window.matchMedia("(min-width: 768px)").matches;
  if (!isDesktop) return { top: 56, left: 0 };
  const raw = getComputedStyle(document.documentElement).getPropertyValue("--sidebar-width").trim();
  const left = Number.parseInt(raw, 10);
  return { top: 0, left: Number.isFinite(left) ? left : 190 };
}
