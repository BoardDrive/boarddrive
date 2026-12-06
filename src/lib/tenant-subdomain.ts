/**
 * Vanity subdomain → path redirects (looks only).
 *
 * When TENANT_SUBDOMAIN_ROOT=boarddrive.com, a request to
 *   https://lhs.boarddrive.com/archive
 * 308-redirects to
 *   https://boarddrive.com/lhs/archive
 *
 * Requires DNS: wildcard *.boarddrive.com (or per-tenant CNAMEs) pointed at
 * the same deployment as the apex. Auth stays on the apex path URLs.
 *
 * Separately, LEGACY_HOST_TENANTS maps a retired host to the tenant it became
 * (docs/client-migration.md, Cutover step 5). A district that used to have its
 * own deployment on app.boarddrive.com and now lives at boarddrive.com/chsd901
 * sets `app.boarddrive.com=chsd901`, and every old bookmark, emailed agenda
 * link and browser autocomplete keeps working.
 */

import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { parseSlugFromPath, RESERVED_PATHS, SLUG_RE } from "./auth-tenant";
import { isMultiTenant } from "./deployment";
import { tenantLoginPath } from "./login-redirect";
import { platformLoginPath } from "./platform-login";

/** Apex domain that owns vanity tenant subdomains, e.g. `boarddrive.com`. */
export function tenantSubdomainRoot(): string | null {
  const raw = process.env.TENANT_SUBDOMAIN_ROOT?.trim().toLowerCase();
  if (!raw) return null;
  // Hostname only — no scheme, path, or port.
  if (/[/:\s]/.test(raw)) return null;
  return raw.replace(/^\.+/, "").replace(/\.+$/, "") || null;
}

const RESERVED_SUBDOMAINS = new Set([
  "www",
  "app",
  "api",
  "mail",
  "smtp",
  "ftp",
  "cdn",
  "static",
  "assets",
  "status",
  "docs",
  "help",
  "support",
  "staging",
  "preview",
  "dev",
  "test",
  "vercel",
]);

function requestHostname(req: NextRequest): string | null {
  // Prefer the proxy-injected host (Vercel/Railway); never trust a client-only
  // Host over x-forwarded-host when both exist behind a reverse proxy.
  const forwarded = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const host = (forwarded || req.headers.get("host") || "").trim().toLowerCase();
  if (!host) return null;
  return host.replace(/:\d+$/, "");
}

function canonicalApexOrigin(root: string): string {
  const auth = process.env.AUTH_URL?.trim().replace(/\/$/, "");
  if (auth) {
    try {
      const u = new URL(auth);
      const h = u.hostname.toLowerCase();
      if (h === root || h === `www.${root}` || h.endsWith(`.${root}`)) {
        // Always land on the apex (path-style tenants), keep AUTH_URL's scheme.
        return `${u.protocol}//${root}`;
      }
    } catch {
      /* fall through */
    }
  }
  return `https://${root}`;
}

/**
 * Where this deployment actually serves tenants — the origin a retired host
 * should hand its visitors to. Prefers the vanity apex (which is where
 * canonicalApexOrigin already lands, even if AUTH_URL still names a
 * subdomain), then AUTH_URL, then nothing.
 */
function canonicalAppOrigin(): string | null {
  const root = tenantSubdomainRoot();
  if (root) return canonicalApexOrigin(root);

  const auth = process.env.AUTH_URL?.trim().replace(/\/$/, "");
  if (auth) {
    try {
      const u = new URL(auth);
      return `${u.protocol}//${u.host}`;
    } catch {
      /* fall through */
    }
  }
  return null;
}

/**
 * `LEGACY_HOST_TENANTS` → `Map<host, slug>`.
 *
 * Format: comma-separated `host=slug` pairs, e.g.
 * `app.boarddrive.com=chsd901,agenda.oldschool.org=oldschool`.
 * Malformed or non-slug entries are dropped rather than throwing — a typo in
 * an env var must not take the whole proxy down.
 */
export function legacyHostTenantMap(): Map<string, string> {
  const map = new Map<string, string>();
  const raw = process.env.LEGACY_HOST_TENANTS?.trim();
  if (!raw) return map;

  for (const pair of raw.split(",")) {
    const [hostPart, slugPart] = pair.split("=");
    if (!hostPart || !slugPart) continue;
    const host = hostPart.trim().toLowerCase().replace(/:\d+$/, "");
    const slug = slugPart.trim().toLowerCase();
    if (!host || /[/:\s]/.test(host)) continue;
    if (!SLUG_RE.test(slug) || RESERVED_PATHS.has(slug)) continue;
    map.set(host, slug);
  }
  return map;
}

/**
 * A district's retired host → its slug on this deployment.
 *
 * `https://app.boarddrive.com/chsd901/dashboard` 308-redirects to
 * `https://boarddrive.com/chsd901/dashboard` — the old deployment was
 * path-slug routed as well, so its links mostly need only a new host. The
 * mapped slug is added for paths that carry no district of their own
 * (unslugged routes like /dashboard), and the bare root goes to the district's
 * login page, which is what the old host's root was for. Runs before
 * subdomainTenantRedirect, since a legacy host can sit under the vanity root
 * (`app.` is a reserved subdomain there, so the two never both fire).
 *
 * `/api/auth/*` is deliberately left alone: AUTH_REDIRECT_PROXY_URL may still
 * point Google's OAuth callback at the old host for every tenant, and bouncing
 * that round trip to another origin would break sign-in fleet-wide. Nobody
 * bookmarks a callback URL, so there is nothing to preserve by redirecting it.
 */
export function legacyHostTenantRedirect(req: NextRequest): NextResponse | null {
  const map = legacyHostTenantMap();
  if (map.size === 0) return null;

  const host = requestHostname(req);
  if (!host) return null;
  const slug = map.get(host);
  if (!slug) return null;

  const { pathname, search } = req.nextUrl;
  if (pathname === "/api/auth" || pathname.startsWith("/api/auth/")) return null;

  const origin = canonicalAppOrigin();
  if (!origin) return null;
  // Never redirect a host to itself — a misconfigured map would otherwise loop.
  try {
    if (new URL(origin).host.toLowerCase().replace(/:\d+$/, "") === host) return null;
  } catch {
    return null;
  }

  // The bare root of a retired host is a sign-in habit, not a browse habit:
  // users typed app.boarddrive.com and let the old deployment recognise them
  // and route them onward. Send them to the district's login door rather than
  // the public archive that /{slug} rewrites to — the old host's job was to be
  // the way in. (This is where a legacy host differs from a vanity subdomain,
  // which is a shared public URL and keeps landing on /{slug}.)
  if (pathname === "/") {
    return NextResponse.redirect(new URL(`${tenantLoginPath(slug)}${search}`, origin), 308);
  }

  // The old deployment was path-slug routed too, so most of its links already
  // carry a district: app.boarddrive.com/chsd901/dashboard only needs its host
  // changed. Prefix the mapped slug only when the path names no district of its
  // own — unslugged app routes like /dashboard or /login, which every reserved
  // first segment covers. A path naming a DIFFERENT district (an old host that
  // served more than one) passes through untouched rather than being dragged
  // under the mapped slug.
  const carriesItsOwnSlug = parseSlugFromPath(pathname) !== null;
  const dest = new URL(
    carriesItsOwnSlug ? `${pathname}${search}` : `/${slug}${pathname}${search}`,
    origin
  );
  return NextResponse.redirect(dest, 308);
}

/**
 * If this request arrived on `{slug}.{TENANT_SUBDOMAIN_ROOT}`, redirect to
 * `{apex}/{slug}{path}{query}`. Returns null when no subdomain redirect applies.
 */
export function subdomainTenantRedirect(req: NextRequest): NextResponse | null {
  if (!isMultiTenant()) return null;
  const root = tenantSubdomainRoot();
  if (!root) return null;

  const host = requestHostname(req);
  if (!host || host === root || host === `www.${root}`) return null;
  if (!host.endsWith(`.${root}`)) return null;

  const sub = host.slice(0, -(root.length + 1));
  // Only a single label: school1.boarddrive.com — not a.b.boarddrive.com
  if (!sub || sub.includes(".")) return null;
  if (!SLUG_RE.test(sub)) return null;
  if (RESERVED_PATHS.has(sub) || RESERVED_SUBDOMAINS.has(sub)) return null;
  const secret = platformLoginPath();
  if (secret && sub === secret) return null;

  const path = req.nextUrl.pathname === "/" ? "" : req.nextUrl.pathname;
  const dest = new URL(`/${sub}${path}${req.nextUrl.search}`, canonicalApexOrigin(root));
  return NextResponse.redirect(dest, 308);
}
