/**
 * Obscure platform-admin login + marketing redirects (multi-tenant).
 *
 * When PLATFORM_LOGIN_PATH is set, unslugged /login is no longer the
 * platform sign-in — only /{PLATFORM_LOGIN_PATH} is (proxied rewrite to
 * /login). PUBLIC_HOME_URL controls where bare / and other "go away"
 * redirects send visitors (e.g. https://www.boarddrive.com).
 *
 * Neither is a security boundary — credentials still are. These just keep
 * the platform entry point off the obvious URL.
 */

import { SLUG_RE } from "./auth-tenant";

/** Single path segment for the obscure platform login, or null if unset. */
export function platformLoginPath(): string | null {
  const raw = process.env.PLATFORM_LOGIN_PATH?.trim();
  if (!raw) return null;
  // Allow with or without leading slash; reject multi-segment / reserved junk.
  const segment = raw.replace(/^\/+/, "").replace(/\/+$/, "").toLowerCase();
  if (!segment || segment.includes("/") || !SLUG_RE.test(segment)) return null;
  // Never collide with built-in app routes.
  const blocked = new Set([
    "login",
    "platform",
    "api",
    "admin",
    "dashboard",
    "archive",
    "auth",
    "meetings",
    "_next",
  ]);
  if (blocked.has(segment)) return null;
  return segment;
}

/** Absolute marketing / public site URL, or null if unset. */
export function publicHomeUrl(): string | null {
  const raw = process.env.PUBLIC_HOME_URL?.trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    // Normalize: no trailing slash (we append paths when needed).
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

// NOTE: there is deliberately no platformLoginHref() any more. Nothing in the
// app may link or redirect to the platform-admin login — the operator reaches
// it by typing PLATFORM_LOGIN_PATH. Every "we don't know the tenant" path uses
// tenantlessFallbackUrl() below instead. When PLATFORM_LOGIN_PATH is unset
// there is no platform login at all; a bare /login is a district door only.

/** True when pathname is exactly the obscure platform-login path. */
export function isPlatformLoginPathname(pathname: string): boolean {
  const secret = platformLoginPath();
  if (!secret) return false;
  return pathname === `/${secret}` || pathname === `/${secret}/`;
}

/**
 * Request header the proxy stamps on the obscure platform-login rewrite.
 *
 * The rewrite is transparent — /{PLATFORM_LOGIN_PATH} and a bare /login both
 * reach the same page — so this header is the only way the login page can tell
 * "the operator deliberately typed the secret path" from "a district user
 * landed on /login". Nothing else may render the platform-admin form.
 *
 * The proxy strips any client-supplied copy before handling a request, so it
 * cannot be forged from outside. That only protects the obscurity, not access:
 * credentials remain the actual boundary, exactly as for PLATFORM_LOGIN_PATH.
 */
export const PLATFORM_LOGIN_HEADER = "x-platform-login";

/**
 * Where to send someone when no tenant can be determined.
 *
 * Every "we don't know whose district this is" path lands here instead of the
 * platform-admin login: the marketing site when PUBLIC_HOME_URL is set, else
 * the app root. Callers already sitting on "/" must render rather than
 * redirect — sending "/" to "/" is a loop.
 */
export function tenantlessFallbackUrl(): string {
  return publicHomeUrl() ?? "/";
}
