/**
 * Where an unauthenticated visitor gets sent.
 *
 * A link handed to a board member is almost always a deep link —
 * /{slug}/dashboard, /{slug}/admin/users, /{slug}/meetings/{id}/edit. The point
 * of that link is "sign in and come here", so the door it opens must be the
 * district's own login page, with the original path carried as callbackUrl.
 *
 * Only the bare tenant root (/{slug}) stays a public landing — it rewrites to
 * the archive, which is exactly what a public visitor should see.
 *
 * These helpers are pure so the proxy's redirect decisions can be tested
 * without a request, a session, or a database.
 */

import { parseSlugFromPath, SLUG_RE } from "./auth-tenant";
import { safeCallbackPath } from "./safe-redirect";

/**
 * The district login door for `slug`, carrying `callbackPath` so sign-in
 * returns the visitor to the page they actually asked for.
 *
 * `callbackPath` is clamped by safeCallbackPath — a caller passing something
 * off-origin gets no callbackUrl at all rather than an open redirect.
 */
export function tenantLoginPath(slug: string, callbackPath?: string | null): string {
  const base = `/${slug}/login`;
  if (!callbackPath) return base;
  const safe = safeCallbackPath(callbackPath, "");
  if (!safe) return base;
  return `${base}?callbackUrl=${encodeURIComponent(safe)}`;
}

/**
 * Which district an unslugged /login belongs to.
 *
 * Three sources, most authoritative first:
 *   1. the signed-in user's own tenant claim,
 *   2. the bd-login-tenant cookie the proxy sets on /{slug}/login (this is what
 *      survives an OAuth / magic-link round trip),
 *   3. the callbackUrl's own first path segment.
 *
 * (3) is the one that matters for a cold deep link: a visitor with no session
 * and no cookie arrives at /login?callbackUrl=/{slug}/dashboard, and without
 * reading the slug back out of that we'd fall through to "no district known"
 * and bounce them to the public archive — the exact thing this fixes.
 *
 * Returns null when nothing names a district; callers must not guess one.
 */
export function resolveTenantlessLoginSlug(opts: {
  sessionSlug?: string | null;
  cookieSlug?: string | null;
  callbackUrl?: string | null;
}): string | null {
  const { sessionSlug, cookieSlug, callbackUrl } = opts;

  if (sessionSlug) return sessionSlug;

  const cookie = cookieSlug?.toLowerCase() ?? null;
  if (cookie && SLUG_RE.test(cookie)) return cookie;

  // parseSlugFromPath rejects reserved first segments (/admin, /dashboard, …)
  // and anything that isn't slug-shaped, so a callbackUrl of /dashboard yields
  // null rather than a district named "dashboard".
  const safe = safeCallbackPath(callbackUrl, "");
  if (!safe) return null;
  try {
    return parseSlugFromPath(new URL(safe, "http://placeholder.local").pathname);
  } catch {
    return null;
  }
}
