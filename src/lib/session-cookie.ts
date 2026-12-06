/**
 * "Does this request carry a session at all?" — answered from cookie names
 * alone, without constructing the auth stack.
 *
 * Sessions are JWT-only (`session: { strategy: "jwt" }` in src/lib/auth.ts),
 * so the session cookie IS the session: there is no server-side store to
 * consult and nothing else a request can present. When no such cookie is
 * attached, `auth()` can only return null — but obtaining that null is not
 * free. It re-runs the NextAuth config factory, which reads the provider keys
 * out of the control DB, and the proxy calls it on essentially every request,
 * including the public archive that anonymous visitors land on.
 *
 * So: check the cookie jar first, and skip the whole stack when the answer is
 * already known. This is a fast path, never an authorization decision — a
 * request that DOES carry the cookie still goes through `auth()` in full, and
 * nothing here inspects, trusts, or validates the cookie's contents.
 */

// Auth.js names the cookie `authjs.session-token`, prefixed with `__Secure-`
// when the deployment URL is https, and suffixed `.0`, `.1`, … when the token
// is large enough to be split across chunks (see SessionStore in
// @auth/core/lib/utils/cookie.js).
const SESSION_COOKIE_RE = /^(?:__Secure-)?authjs\.session-token(?:\.\d+)?$/;

/** True when `name` is one of Auth.js's session-token cookies. */
export function isSessionCookieName(name: string): boolean {
  return SESSION_COOKIE_RE.test(name);
}

/** True when any cookie in `names` is an Auth.js session-token cookie. */
export function hasSessionCookie(names: Iterable<string>): boolean {
  for (const name of names) {
    if (isSessionCookieName(name)) return true;
  }
  return false;
}
