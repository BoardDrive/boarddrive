/**
 * The session as the proxy sees it — read from the JWT cookie alone, without
 * running Auth.js's jwt callback, whenever that is safe.
 *
 * Why: the proxy sits in front of the first byte of every page. `auth()` runs
 * the jwt callback, and once a token's role is older than ROLE_REFRESH_TTL_MS
 * (an hour) that callback re-reads the user from the district's database. For
 * anyone returning from a break (a bookmark, an email link) the token is always
 * that old, and the district's Neon compute has usually suspended, so the
 * proxy waited for it to wake before the browser received anything. The root
 * layout's boot loader (AppBootLoader) exists to paint during exactly that
 * wait, and it could not, because the wait came before it.
 *
 * The refresh was not doing anything in the proxy either. `auth()` with no
 * arguments never writes cookies, so the refreshed token was thrown away and
 * the read repeated on every request until the client's /api/auth/session
 * call saved one. That refresh still happens there, and in <AppShell>'s own
 * `auth()`, which runs behind Suspense, after the loader is on screen.
 *
 * Trusting the token's claims here is what the proxy already did: it reads
 * tenantId and role off the session and leaves the authoritative check to the
 * route and page layer (`resolveAuth`, `getAuthUser`), which re-read the user
 * row. The fast path only skips the hourly re-read. It does NOT skip:
 *
 *   - expiry and integrity: `getToken` decrypts with AUTH_SECRET and rejects an
 *     expired or tampered token;
 *   - impersonation: the overlay is re-derived from its cookie and the database
 *     on every request, so any request carrying that cookie gets the full
 *     `auth()`;
 *   - the platform admin: live revocation compares the token against env on
 *     every request, so a PLATFORM_ADMIN token gets the full `auth()`.
 *
 * Anything the fast path cannot read confidently (no secret, a token that fails
 * to decode, a token with no role yet) also falls back to the full `auth()`.
 */
import { getToken, type JWT } from "next-auth/jwt";
import { IMPERSONATION_COOKIE } from "./impersonation";

/** The fields of a session the proxy reads. `Session` from Auth.js satisfies it. */
export interface ProxySession {
  user: {
    role?: string | null;
    tenantId?: string | null;
    tenantSlug?: string | null;
  };
}

/** Sentinel: the fast path cannot answer, run the full `auth()`. */
export const NEEDS_FULL_AUTH = Symbol("needs-full-auth");

const SECURE_SESSION_COOKIE_RE = /^__Secure-authjs\.session-token(?:\.\d+)?$/;

/**
 * Pure: what a decoded token means to the proxy. Mirrors the `session`
 * callback in src/lib/auth.ts for the fields the proxy reads.
 */
export function proxySessionFromToken(
  token: JWT | null,
  hasImpersonationCookie: boolean
): ProxySession | typeof NEEDS_FULL_AUTH {
  if (hasImpersonationCookie) return NEEDS_FULL_AUTH;
  if (!token || typeof token.id !== "string" || !token.id) return NEEDS_FULL_AUTH;
  const role = token.role as string | null | undefined;
  if (role === undefined || role === null || role === "PLATFORM_ADMIN") return NEEDS_FULL_AUTH;

  const tenantId = token.tenantId as string | null | undefined;
  if (!tenantId) return { user: { role: "PUBLIC", tenantId: undefined, tenantSlug: undefined } };
  return {
    user: {
      role,
      tenantId,
      tenantSlug: (token.tenantSlug as string | null | undefined) ?? null,
    },
  };
}

/**
 * Read the session from the request's cookie without the jwt callback, or
 * return NEEDS_FULL_AUTH. Call only when a session cookie is present.
 */
export async function readProxySession(
  req: { headers: Headers },
  cookieNames: string[]
): Promise<ProxySession | typeof NEEDS_FULL_AUTH> {
  const hasImpersonationCookie = cookieNames.includes(IMPERSONATION_COOKIE);
  if (hasImpersonationCookie) return NEEDS_FULL_AUTH;

  const secret = process.env.AUTH_SECRET;
  if (!secret) return NEEDS_FULL_AUTH;

  // Auth.js names (and salts) the cookie by whether it was set over https. The
  // name only selects the salt; a token decrypted under the wrong one fails.
  const secureCookie = cookieNames.some((n) => SECURE_SESSION_COOKIE_RE.test(n));
  let token: JWT | null;
  try {
    token = await getToken({ req, secret, secureCookie });
  } catch {
    return NEEDS_FULL_AUTH;
  }
  return proxySessionFromToken(token, false);
}
