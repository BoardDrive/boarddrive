import type { NextRequest } from "next/server";

/**
 * Login tenant resolution (database-per-tenant).
 *
 * Users live inside each tenant's own database, so sign-in must know WHICH
 * tenant database to authenticate against before any provider runs. The
 * tenant is never carried through the OAuth provider — instead:
 *
 *   1. The proxy sets a short-lived `bd-login-tenant=<slug>` cookie whenever
 *      it serves `/{slug}/login`. The cookie rides the browser through the
 *      whole OAuth round trip (Google redirects back to the same browser) and
 *      through credentials/magic-link POSTs.
 *   2. The credentials form also posts an explicit `tenantSlug` field.
 *   3. Fallback: the `callbackUrl` query param on /api/auth/* requests starts
 *      with `/{slug}/...` — covers magic links opened in a different browser
 *      than the one that requested them (no cookie there).
 *
 * If none of these resolve, sign-in FAILS CLOSED (signIn callback returns
 * false) rather than guessing a tenant.
 */

export const LOGIN_TENANT_COOKIE = "bd-login-tenant";
export const LOGIN_TENANT_COOKIE_MAX_AGE = 15 * 60; // 15 minutes

/**
 * The district this browser last used as a signed-in member (a slug, nothing
 * else). Set by the proxy on a member's protected district request; read only
 * to choose where a platform-admin session lands outside /platform
 * (src/lib/platform-landing.ts). It decides which login page is shown, never
 * who is signed in, so it carries no authority and needs no signature.
 */
export const HOME_DISTRICT_COOKIE = "bd-home-district";
export const HOME_DISTRICT_COOKIE_MAX_AGE = 400 * 24 * 60 * 60; // browsers cap at 400 days

/** Canonical tenant-slug shape — shared by login resolution, the proxy's
 * route matching, and provisioning's CREATE DATABASE guard.
 *
 * Deliberately unbounded in length: this also matches the first path segment on
 * every request, so a cap here would stop routing any district whose slug is
 * already longer. Length is enforced where it actually matters, when a slug is
 * first assigned — see MAX_TENANT_SLUG_LENGTH. */
export const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/**
 * Longest slug a NEW tenant may be given.
 *
 * On the local-postgres fallback, provisioning creates `bd_tenant_<slug>` — and
 * Postgres silently truncates identifiers at 63 bytes. Two districts whose
 * slugs share a long enough prefix would land in the SAME physical database,
 * which is the one failure the database-per-tenant design must never have. The
 * prefix costs 10 characters, so 53 is the hard ceiling; 50 leaves room for the
 * prefix to change without this becoming wrong again.
 *
 * Applied only to newly assigned slugs, never to resolution of existing ones.
 */
export const MAX_TENANT_SLUG_LENGTH = 50;

/** First path segments that are never tenant slugs — the single list shared
 * by the proxy's routing and login-tenant resolution so they can't drift. */
export const RESERVED_PATHS = new Set([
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
  "help",
  // The policy Library's top-level route. Without this the proxy reads the
  // first segment of /policies as a tenant slug, finds no such district, and
  // serves /not-found — and in multi-tenant a district could claim the slug
  // and shadow the route entirely.
  "policies",
  "change-password",
  "contribute",
  "auth",
  // Former internal route tree for LITE-plan tenants. The rewrite and the
  // route tree are both gone — every plan now renders from /{slug}/... — but
  // the slug stays reserved so no district can claim it and so old links and
  // any future re-introduction have nothing to collide with.
  "lite",
  // The no-login agenda-builder demo (src/lib/demo). It must never resolve as
  // a district slug: /demo/api/... is the prefix the demo's fetch shim owns,
  // and a district that claimed "demo" would turn those into real, signed
  // tenant requests against its own database.
  "demo",
  // The Sentry tunnel (tunnelRoute in next.config.ts). The proxy matcher skips
  // it; reserving it stops a district from claiming a slug it could never use.
  "monitoring",
  // The MCP connector's OAuth consent screen (/{slug}/oauth/consent, see
  // src/lib/mcp/oauth.ts). A district slugged "oauth" would shadow it.
  "oauth",
  // First-run setup of a self-hosted install (src/app/(app)/setup): creates
  // the one district when none exists yet.
  "setup",
]);

function isReservedFirstSegment(slug: string): boolean {
  if (RESERVED_PATHS.has(slug)) return true;
  // Lazy import avoided — compare against env directly so login-tenant
  // resolution and the proxy stay in sync without a circular import.
  const secret = process.env.PLATFORM_LOGIN_PATH?.trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  return !!secret && secret === slug;
}

export function parseSlugFromPath(pathname: string): string | null {
  const first = pathname.split("/").filter(Boolean)[0];
  if (!first) return null;
  const slug = first.toLowerCase();
  if (!SLUG_RE.test(slug) || isReservedFirstSegment(slug)) return null;
  return slug;
}

function parseSlugFromCallbackUrl(callbackUrl: string | null): string | null {
  if (!callbackUrl) return null;
  try {
    // callbackUrl may be absolute or relative.
    const url = new URL(callbackUrl, "http://placeholder.local");
    return parseSlugFromPath(url.pathname);
  } catch {
    return null;
  }
}

/**
 * Resolve which tenant a sign-in attempt belongs to from the request that
 * hit /api/auth/*. Returns null when no tenant can be determined — callers
 * must treat that as "refuse to sign in", not "use a default".
 */
export function resolveLoginTenantSlug(req: NextRequest | Request | undefined): string | null {
  if (!req) return null;

  // ① the login-tenant cookie set by the proxy on /{slug}/login
  const cookieHeader = req.headers.get("cookie") ?? "";
  const match = cookieHeader.match(
    new RegExp(`(?:^|;\\s*)${LOGIN_TENANT_COOKIE}=([^;]+)`)
  );
  if (match) {
    const slug = decodeURIComponent(match[1]).toLowerCase();
    if (SLUG_RE.test(slug)) return slug;
  }

  // ② callbackUrl query param (magic link opened in a fresh browser)
  try {
    const url = new URL(req.url);
    const fromCallback = parseSlugFromCallbackUrl(url.searchParams.get("callbackUrl"));
    if (fromCallback) return fromCallback;
  } catch {
    // ignore malformed URLs
  }

  return null;
}
