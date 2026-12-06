import type { Role } from "./types";

/**
 * Role gate for the privileged route trees reached through a tenant slug.
 *
 * `proxy()` has always carried these checks, but they sit *after*
 * `handleTenantRouting()`, which returns a rewrite for every resolvable
 * `/{slug}/...` request — so on the slugged URLs the app actually links to
 * (`/lhs/admin/users`, `/lhs/platform/tenants`) they never ran. Every page
 * behind them re-checks with `getAuthUser()` against the tenant database, so
 * nothing was exposed; what was missing was the outer layer that stops a
 * READER or BOARD_MEMBER from rendering an admin shell at all.
 *
 * This runs on the JWT's role claim, which is refreshed only every
 * ROLE_REFRESH_TTL_MS. That staleness is exactly why it is not the boundary:
 * the page-level `getAuthUser()` check remains authoritative, and this is the
 * cheap gate in front of it.
 */

/** Roles that may open a district's own /admin tree. */
const TENANT_ADMIN_ROLES: ReadonlySet<string> = new Set<Role>([
  "PLATFORM_ADMIN",
  "SUPERUSER",
  "ADMIN",
]);

/** True when `path` is `base` itself or a descendant of it (never `/adminXYZ`). */
function isUnder(path: string, base: string): boolean {
  return path === base || path.startsWith(`${base}/`);
}

/**
 * May a signed-in member of this tenant open `path`?
 *
 * `path` is the tenant-relative portion of the URL (`/admin/users` for
 * `/lhs/admin/users`) — pass the DECODED form so `/%61dmin/users` cannot walk
 * around the prefix match.
 *
 * Returns the reason to refuse, or null to allow:
 *   "platform" — the platform tree is for PLATFORM_ADMIN only, and a platform
 *                admin is redirected to /platform/tenants before this runs, so
 *                anyone still here is a tenant user who does not belong.
 *   "admin"    — the district admin tree, closed to STAFF, the board roles,
 *                and READER.
 */
export function tenantRouteDenial(
  path: string,
  role: string | null | undefined
): "platform" | "admin" | null {
  if (isUnder(path, "/platform")) return "platform";
  if (isUnder(path, "/admin") && !TENANT_ADMIN_ROLES.has(role ?? "")) {
    return "admin";
  }
  return null;
}

/**
 * `decodeURIComponent`, or null when the input is not decodable.
 *
 * A malformed escape (`/lhs/%ZZ`) makes `decodeURIComponent` throw, which in
 * middleware means a 500 for the whole request. Returning the RAW path instead
 * is not a safe fallback, and it is worth being precise about why: the proxy's
 * `isPublicTenantPath` is an ALLOWLIST, and the raw form can satisfy it where
 * the decoded form would not — `/meetings/ab%ZZc` matches
 * `^/meetings/[^/]+$` verbatim. Meanwhile `tenantRouteDenial` is a DENYLIST,
 * where a non-matching value means *allow*. No single fallback string is safe
 * for both directions.
 *
 * So there is no fallback: an undecodable path is refused outright at the
 * proxy with a 400. That fails closed for the allowlist and the denylist
 * alike, and turns a 500 into an accurate status.
 */
export function decodePathStrict(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

/**
 * Paths under /{slug} that anyone may open, signed in or not: the public
 * archive, a published meeting, the login doors, and the API routes those
 * pages call (each of which enforces its own visibility). Everything else
 * needs a member of the district. Pass the DECODED tenant-relative path.
 *
 * Shared by the proxy and src/lib/tenant-page-guard.ts (the pages the proxy
 * no longer fronts), so the two cannot disagree about what is public.
 */
export function isPublicTenantPath(decodedRestPath: string): boolean {
  return (
    decodedRestPath === "/" ||
    decodedRestPath === "/archive" ||
    decodedRestPath === "/login" ||
    // Entry point for an admin-sent sign-in link. Must be public: the whole
    // point is that the member is NOT signed in yet, and gating it would
    // redirect the click to /login and drop the token on the floor.
    decodedRestPath === "/auth/link" ||
    decodedRestPath.startsWith("/api/auth") ||
    decodedRestPath.startsWith("/api/config/") ||
    (!!decodedRestPath.match(/^\/meetings\/[^/]+$/) && !decodedRestPath.includes("/edit")) ||
    // Agenda PDF is publicly downloadable; the route enforces auth for the board version
    !!decodedRestPath.match(/^\/api\/meetings\/[^/]+\/agenda-pdf$/) ||
    // Approved minutes download is public — the route only serves non-private
    // minutes files for published meetings (DRAFT 404s for anonymous callers)
    !!decodedRestPath.match(/^\/api\/meetings\/[^/]+\/minutes-file\/download$/) ||
    // Viewer hydration endpoint for the public meeting page — the route applies
    // the same role-based filtering as /meetings/[id] (private sections/items
    // stripped for anonymous viewers, DRAFT/REVIEW meetings 404). Must be public
    // or the published agenda renders with no items for unauthenticated visitors.
    !!decodedRestPath.match(/^\/api\/meetings\/[^/]+\/viewer-sections$/) ||
    // Attachment file proxy — the route itself gates private/unpublished
    // content (404 without a qualifying session); must be public here or
    // anonymous visitors can't open attachments on published meetings.
    !!decodedRestPath.match(/^\/api\/attachments\/[^/]+\/file$/)
  );
}
