import { auth } from "@/lib/auth";
import { NextRequest, NextResponse } from "next/server";
import { tenantRewriteUrl } from "@/lib/tenant-rewrite";
import { getTenantBySlug } from "./lib/tenant";
import { isMultiTenant } from "./lib/deployment";
import { defaultTenantSlug } from "./lib/db/single-project";
import {
  HOME_DISTRICT_COOKIE,
  HOME_DISTRICT_COOKIE_MAX_AGE,
  LOGIN_TENANT_COOKIE,
  LOGIN_TENANT_COOKIE_MAX_AGE,
  RESERVED_PATHS,
} from "./lib/auth-tenant";
import { districtDoorFor } from "./lib/platform-landing";
import { IMPERSONATION_COOKIE } from "./lib/impersonation";
import { resolveTenantlessLoginSlug, tenantLoginPath } from "./lib/login-redirect";
import { TENANT_SIGNATURE_HEADER, signTenantContext } from "./lib/tenant-signature";
import {
  isPlatformLoginPathname,
  platformLoginPath,
  publicHomeUrl,
  tenantlessFallbackUrl,
  PLATFORM_LOGIN_HEADER,
} from "./lib/platform-login";
import { legacyHostTenantRedirect, subdomainTenantRedirect } from "./lib/tenant-subdomain";
import { hasSessionCookie } from "./lib/session-cookie";
import { BOOT_PARAM, rootRedirectPath } from "./lib/root-redirect";
import { NEEDS_FULL_AUTH, readProxySession, type ProxySession } from "./lib/proxy-session";
import {
  rateLimitPath,
  rateLimitTier,
  TIERS,
  type RateLimitTier,
} from "./lib/rate-limit-path";
import {
  decodePathStrict,
  isPublicTenantPath as isPublicTenantPath_,
  tenantRouteDenial,
} from "./lib/tenant-route-guard";
import { isDemoPath } from "./lib/demo/constants";
import { coldMark } from "./lib/cold-start";

// Routes that require authentication
const protectedRoutes = ["/dashboard", "/admin", "/policies"];

/**
 * The session, skipped entirely when the request carries no session cookie,
 * and read from the cookie alone (no database) whenever that is safe.
 *
 * Every `auth()` call rebuilds the NextAuth config (a control-DB read for the
 * provider keys) and the proxy makes one on essentially every request — so an
 * anonymous visitor typing /{slug} was paying for the whole auth stack to be
 * told, correctly, that they are anonymous. Sessions are JWT-only, so the
 * cookie's absence is a complete answer. See src/lib/session-cookie.ts.
 */
async function sessionIfPresent(req: NextRequest): Promise<ProxySession | null> {
  const names = req.cookies.getAll().map((c) => c.name);
  if (!hasSessionCookie(names)) return null;
  // Read the JWT without the jwt callback's hourly database re-read, which
  // held the first byte of the page until a suspended district database woke
  // (see src/lib/proxy-session.ts). Falls back to the full auth() whenever the
  // cookie alone cannot answer — impersonation, the platform admin, a token
  // that will not decode.
  const fast = await readProxySession(req, names);
  if (fast !== NEEDS_FULL_AUTH) return fast;
  return await auth();
}

/* ------------------------------------------------------------------ */
/*  In-memory sliding-window rate limiter                             */
/*                                                                    */
/*  The store is a per-instance in-memory Map: it resets on cold      */
/*  start and is NOT shared across concurrent serverless instances.   */
/*  This is best-effort burst/abuse protection, not precise,          */
/*  cluster-wide accounting. On a single long-running container       */
/*  (e.g. Railway) the count holds across the whole window; on Vercel */
/*  it holds per instance. A durable shared store (Upstash/Vercel KV) */
/*  would be required for cross-instance enforcement.                 */
/* ------------------------------------------------------------------ */

interface RateLimitEntry {
  timestamps: number[];
}

const store = new Map<string, RateLimitEntry>();

function isRateLimited(key: string, tier: RateLimitTier): boolean {
  const { window, max } = TIERS[tier];
  const now = Date.now();
  const entry = store.get(key);

  if (!entry) {
    store.set(key, { timestamps: [now] });
    return false;
  }

  entry.timestamps = entry.timestamps.filter((t) => now - t < window);
  if (entry.timestamps.length >= max) return true;

  entry.timestamps.push(now);
  return false;
}

let lastCleanup = Date.now();
const CLEANUP_INTERVAL = 300_000; // 5 minutes

function cleanup() {
  const now = Date.now();
  if (now - lastCleanup < CLEANUP_INTERVAL) return;
  lastCleanup = now;
  const maxWindow = 300_000; // Must cover the longest tier window (auth: 5min)
  for (const [key, entry] of store) {
    entry.timestamps = entry.timestamps.filter((t) => now - t < maxWindow);
    if (entry.timestamps.length === 0) store.delete(key);
  }
}

function checkRateLimit(rawPathname: string, headers: Headers): NextResponse | null {
  const pathname = rateLimitPath(rawPathname);
  if (!pathname.startsWith("/api/") || pathname === "/api/health") {
    return null;
  }

  cleanup();

  // Derive the client IP from headers the platform sets, NOT the client.
  // The left-most X-Forwarded-For value is attacker-controlled (a forged
  // first hop), so keying on it lets an attacker rotate a fake IP per request
  // and never trip the limiter. Prefer x-real-ip (Vercel/most reverse proxies
  // overwrite this with the true peer; the client cannot forge it), and only
  // fall back to XFF using the LAST appended hop — the value the proxy injects.
  const realIp = headers.get("x-real-ip")?.trim();
  const xff = headers.get("x-forwarded-for");
  const fallback = xff
    ?.split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .pop();
  const ip = realIp || fallback || "unknown";
  const tier = rateLimitTier(pathname);
  const key = `${ip}:${tier}`;

  if (isRateLimited(key, tier)) {
    const { window } = TIERS[tier];
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: { "Retry-After": String(Math.ceil(window / 1000)) },
      }
    );
  }

  return null;
}

/* ------------------------------------------------------------------ */
/*  Tenant path routing — extracts /{slug}/... from the URL,          */
/*  resolves the tenant, checks the session's tenant claim, and       */
/*  injects x-tenant-id / x-tenant-slug / x-tenant-plan headers.      */
/*  Works for both single-tenant and multi-tenant deployments.        */
/* ------------------------------------------------------------------ */

async function handleTenantRouting(request: NextRequest): Promise<NextResponse | null> {
  const url = new URL(request.url);
  const { pathname } = url;
  // ?tenant= query param is dev-only for testing tenant routing without slug URLs
  const devSlug = process.env.NODE_ENV === "development" ? url.searchParams.get("tenant") : null;

  // Extract slug from first path segment: /school123/meetings/... → "school123"
  const match = pathname.match(/^\/([a-z0-9][a-z0-9-]*)(\/.*)?$/);
  const pathSlug = match?.[1];
  const restPath = match?.[2] || "/";

  const slug = devSlug || pathSlug;

  // Treat PLATFORM_LOGIN_PATH like a reserved segment so it never resolves as a tenant.
  const secretLogin = process.env.PLATFORM_LOGIN_PATH?.trim()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .toLowerCase();
  if (!slug || RESERVED_PATHS.has(slug) || (secretLogin && slug === secretLogin)) {
    return null; // No tenant context — fall through to normal routing
  }

  // Resolve tenant by slug
  const tenant = await getTenantBySlug(slug);

  if (!tenant) {
    // A fresh self-hosted install: the root redirect sends everyone to the
    // configured district, which does not exist until first-run setup has
    // created it. /setup itself refuses once any district exists.
    if (!isMultiTenant() && slug === defaultTenantSlug()) {
      return NextResponse.redirect(new URL("/setup", request.url));
    }
    return NextResponse.redirect(new URL("/not-found", request.url));
  }

  if (tenant.status === "SUSPENDED") {
    return NextResponse.redirect(new URL("/suspended", request.url));
  }

  // Determine if this tenant path requires membership
  // Public tenant pages: archive, viewing published meetings, login
  // Decode restPath to prevent URL-encoding bypasses (e.g. %2f → /)
  const decodedRestPath = decodePathStrict(restPath);
  // Undecodable path: refuse rather than guess. The public-path test below is
  // an allowlist and the /admin gate is a denylist, so no fallback value is
  // safe in both directions — see decodePathStrict.
  if (decodedRestPath === null) {
    return NextResponse.json({ error: "Malformed URL" }, { status: 400 });
  }
  const isPublicTenantPath = isPublicTenantPath_(decodedRestPath);

  // Authenticated users are locked to their own tenant — even on public paths.
  // If they navigate to another tenant's slug, redirect to their own equivalent URL.
  if (isPublicTenantPath) {
    const session = await sessionIfPresent(request);
    if (
      session?.user?.tenantSlug &&
      session.user.tenantSlug !== slug &&
      session.user.role !== "PLATFORM_ADMIN"
    ) {
      return NextResponse.redirect(
        new URL(`/${session.user.tenantSlug}${restPath}`, request.url)
      );
    }
  }

  // Set below when a member (not an impersonator) passes this district's gate.
  let rememberHomeDistrict = false;

  // Protected tenant pages require authentication + membership
  if (!isPublicTenantPath) {
    const session = await sessionIfPresent(request);

    if (!session?.user) {
      // Not logged in — send them to THIS district's login door.
      //
      // It used to be the unslugged /login, which cannot know the district: with
      // no session and no bd-login-tenant cookie (a cold link from an email has
      // neither) that handler falls through to "no tenant known" and bounces to
      // the base URL, which DEFAULT_TENANT_SLUG then turns into the public
      // archive. A board member handed a /{slug}/dashboard link landed on the
      // archive instead of a sign-in prompt. The slug is right here — use it.
      return NextResponse.redirect(
        new URL(
          tenantLoginPath(slug, `/${slug}${restPath}${url.search}`),
          request.url
        )
      );
    }

    // A platform-admin session is not a district session. Send it to this
    // district's login page, never to /platform: the app is the default, and
    // the platform UI is reached only by going there (src/lib/platform-landing.ts).
    if (session.user.role === "PLATFORM_ADMIN") {
      return NextResponse.redirect(
        new URL(districtDoorFor(slug, `/${slug}${restPath}${url.search}`), request.url)
      );
    }

    // Membership check: trust the JWT's tenant claim (stamped at sign-in).
    // The route layer (resolveAuth in api-auth.ts) re-verifies authoritatively
    // against the tenant DB, closing the staleness window — the proxy doesn't
    // need a DB query per request.
    const isMember = session.user.tenantId === tenant.id;

    if (!isMember) {
      const loginUrl = new URL("/login", request.url);
      loginUrl.searchParams.set("error", "AccessDenied");
      return NextResponse.redirect(loginUrl);
    }

    // Role gate for /admin and /platform. The equivalent checks at the bottom
    // of proxy() only see unslugged paths, and this function returns a rewrite
    // for every /{slug}/... request — so on the URLs the app actually links to
    // they never ran, and a READER could render the admin shell. The pages
    // behind it re-check with getAuthUser() against the tenant DB (which is why
    // nothing was reachable through it); this is the cheap outer layer.
    const denial = tenantRouteDenial(decodedRestPath, session.user.role);
    if (denial) {
      return NextResponse.redirect(
        new URL(`/${slug}/dashboard`, request.url)
      );
    }
    rememberHomeDistrict =
      !request.cookies.has(IMPERSONATION_COOKIE) &&
      request.cookies.get(HOME_DISTRICT_COOKIE)?.value !== tenant.slug;
  }

  // Inject tenant context headers and rewrite path.
  // Strip any client-provided x-tenant-* headers first to prevent spoofing.
  const requestHeaders = new Headers(request.headers);
  requestHeaders.delete("x-tenant-id");
  requestHeaders.delete("x-tenant-slug");
  requestHeaders.delete("x-tenant-plan");
  requestHeaders.delete(TENANT_SIGNATURE_HEADER);
  requestHeaders.set("x-tenant-id", tenant.id);
  requestHeaders.set("x-tenant-slug", tenant.slug);
  requestHeaders.set("x-tenant-plan", tenant.plan);
  // Lets the root layout pick the right boot skeleton before any route code
  // runs, so a cold load paints the shape of the page it is fetching instead
  // of a generic placeholder it then has to swap out. Slug already stripped.
  // Not security-sensitive (it only chooses a placeholder), but it is stripped
  // and re-set here like the others so a client cannot inject it.
  requestHeaders.delete("x-route-path");
  requestHeaders.set("x-route-path", decodedRestPath);
  // Sign the tenant id, plan and slug together so downstream getTenantContext()
  // can prove this header set was written by the proxy (not forged on a
  // proxy-excluded path) — and can then trust the plan and slug as they stand,
  // instead of re-reading the registry to re-derive them.
  requestHeaders.set(
    TENANT_SIGNATURE_HEADER,
    signTenantContext({ id: tenant.id, plan: tenant.plan, slug: tenant.slug })
  );

  // The login page (and the /api/auth round trip it kicks off) must know
  // which tenant database to authenticate against. Set a short-lived cookie
  // that rides the browser through the whole OAuth/magic-link flow — see
  // src/lib/auth-tenant.ts.
  const setLoginTenantCookie = (res: NextResponse) => {
    if (
      decodedRestPath === "/login" ||
      // /{slug}/auth/link is what carries the district through a cold email
      // click: the cookie set here is still in the browser when the token
      // turns out to be expired, which is what lets Auth.js's error redirect
      // land on this district's login page instead of the base URL.
      decodedRestPath === "/auth/link" ||
      decodedRestPath.startsWith("/api/auth")
    ) {
      res.cookies.set(LOGIN_TENANT_COOKIE, tenant.slug, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: LOGIN_TENANT_COOKIE_MAX_AGE,
      });
    }
    if (rememberHomeDistrict) {
      res.cookies.set(HOME_DISTRICT_COOKIE, tenant.slug, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: HOME_DISTRICT_COOKIE_MAX_AGE,
      });
    }
    return res;
  };

  // If slug came from path (not query param), rewrite to strip it.
  // /{slug} with no trailing path → rewrite to /archive (tenant landing page).
  //
  // Every plan now renders from the same route tree — LITE is a pared-down
  // DEFAULT, not a separate application (docs/lite-plan.md §3b). The public URL
  // was already identical across plans; what has gone is the internal `/lite`
  // rewrite target behind it.
  if (pathSlug && !devSlug) {
    // A signed-in member of this district opening the bare /{slug} (the vanity
    // subdomain root, a bookmark) wants their dashboard, not the public
    // archive this path rewrites to for everyone else.
    if (restPath === "/") {
      const memberSession = await sessionIfPresent(request);
      const role = memberSession?.user?.role;
      if (
        memberSession?.user?.tenantId === tenant.id &&
        role &&
        role !== "READER" &&
        role !== "PLATFORM_ADMIN"
      ) {
        return NextResponse.redirect(new URL(`/${slug}/dashboard`, request.url));
      }
    }
    // The bare /{slug} is answered by src/app/[tenant]/page.tsx (the archive),
    // so it shares the root layout every other district page renders under —
    // rewriting it to /archive would put it in the (app) tree, and the first
    // click from it would be a full page load. See
    // scripts/gen-tenant-routes.mjs.
    if (restPath === "/") {
      return setLoginTenantCookie(NextResponse.next({ request: { headers: requestHeaders } }));
    }
    return setLoginTenantCookie(
      NextResponse.rewrite(tenantRewriteUrl(restPath, request.url), {
        request: { headers: requestHeaders },
      })
    );
  }

  return setLoginTenantCookie(
    NextResponse.next({
      request: { headers: requestHeaders },
    })
  );
}

/* ------------------------------------------------------------------ */
/*  Proxy (auth + routing)                                            */
/* ------------------------------------------------------------------ */

export default async function proxy(req: NextRequest) {
  // Once per instance: the gap from register:end is loading the proxy's code.
  coldMark("proxy:first-request");
  // Retired host: app.boarddrive.com/... → boarddrive.com/chsd901/...
  // A district that used to run its own deployment on its own hostname keeps
  // its bookmarks working after being imported here (LEGACY_HOST_TENANTS).
  const legacyRedirect = legacyHostTenantRedirect(req);
  if (legacyRedirect) return legacyRedirect;

  // Vanity host: lhs.boarddrive.com/... → boarddrive.com/lhs/...
  const subdomainRedirect = subdomainTenantRedirect(req);
  if (subdomainRedirect) return subdomainRedirect;

  // Self-service magic-link sign-in (POST /api/auth/signin/resend) is gated
  // per-tenant in auth.ts's signIn callback (selfServiceMagicLinkEnabled),
  // not here — the tenant isn't resolved yet at this point in the proxy, and
  // request volume on the path is bounded below by the "email" rate-limit tier.

  // Rate limit API routes before anything else — and before handleTenantRouting,
  // which returns a rewrite for every /{slug}/... request and used to short-
  // circuit this check entirely. It also runs before the tenant lookup so a
  // flood costs no control-DB round trips.
  const rateLimitResponse = checkRateLimit(req.nextUrl.pathname, req.headers);
  if (rateLimitResponse) return rateLimitResponse;

  // Tenant routing — extracts slug from URL, resolves tenant, injects headers
  const tenantResponse = await handleTenantRouting(req);
  if (tenantResponse) return tenantResponse;

  // For requests that bypass tenant routing (reserved paths like /api/..., /login, etc.),
  // strip any client-provided x-tenant-* headers to prevent spoofing.
  // handleTenantRouting injects these headers legitimately via URL slug resolution;
  // if we reach here, no tenant context was established by the proxy.
  const strippedHeaders = new Headers(req.headers);
  strippedHeaders.delete("x-tenant-id");
  strippedHeaders.delete("x-tenant-slug");
  strippedHeaders.delete("x-tenant-plan");
  strippedHeaders.delete(TENANT_SIGNATURE_HEADER);
  // Only the secret-path rewrite below may claim this. Stripping the inbound
  // copy keeps a caller from rendering the platform-admin form by sending the
  // header themselves.
  strippedHeaders.delete(PLATFORM_LOGIN_HEADER);
  // Non-tenant paths get x-route-path too. handleTenantRouting sets it for
  // /{slug}/... requests, but a reserved path like /signup never reaches that
  // branch, so the root layout saw no header and fell back to the generic boot
  // skeleton — which paints a sidebar. On a route that renders no chrome, that
  // is a flash of exactly the thing the route is avoiding. Deleted first and
  // re-set from the URL for the same reason as the tenant branch: it only
  // chooses a placeholder, but a client should not get to choose it either.
  strippedHeaders.delete("x-route-path");
  strippedHeaders.set("x-route-path", req.nextUrl.pathname);
  const safeNext = () => NextResponse.next({ request: { headers: strippedHeaders } });

  const { pathname } = req.nextUrl;
  // Use AUTH_URL as base for redirects — req.nextUrl.origin is localhost:3000
  // inside the container when running behind Railway's reverse proxy.
  const origin = process.env.AUTH_URL?.replace(/\/$/, "") ?? req.nextUrl.origin;

  // Deployments that are architecturally multi-tenant but only ever serve one
  // real district (e.g. a district's own instance used to test features
  // before they go out to the actual multi-tenant deployment) can set
  // DEFAULT_TENANT_SLUG to send the bare root straight to their tenant —
  // equivalent to the visitor typing /{slug}/ themselves, and takes priority
  // over the marketing redirect below since it names a specific deployment.
  // This does NOT touch tenant-context resolution (still never falls back to
  // DEFAULT_TENANT_SLUG there) — it's just a redirect before any of that runs.
  //
  // A signed-in visitor goes straight to where that chain of redirects used to
  // end (their dashboard), in one hop instead of three (src/lib/root-redirect.ts).
  const rootSlug = defaultTenantSlug();
  if (pathname === "/" && rootSlug) {
    const session = await sessionIfPresent(req);
    const dest = new URL(rootRedirectPath(rootSlug, session), origin);
    // Carry the service worker's pass-through marker (public/sw.js) across the
    // hop, or the redirected request would be answered with the loader again.
    if (req.nextUrl.searchParams.has(BOOT_PARAM)) dest.searchParams.set(BOOT_PARAM, "1");
    return NextResponse.redirect(dest);
  }

  const marketing = publicHomeUrl();
  const secretLogin = platformLoginPath();

  // Multi-tenant: obscure platform entry + send casual visitors to the
  // marketing site when PUBLIC_HOME_URL / PLATFORM_LOGIN_PATH are configured.
  if (isMultiTenant()) {
    if (pathname === "/" && marketing) {
      return NextResponse.redirect(marketing);
    }

    // Obscure path → rewrite to /login (browser URL stays secret). The header
    // is what lets the login page render the platform-admin form — this rewrite
    // is the only place that sets it, so a bare /login can never show that form.
    if (secretLogin && isPlatformLoginPathname(pathname)) {
      const platformHeaders = new Headers(strippedHeaders);
      platformHeaders.set(PLATFORM_LOGIN_HEADER, "1");
      const res = NextResponse.rewrite(new URL("/login", req.url), {
        request: { headers: platformHeaders },
      });
      res.cookies.set(LOGIN_TENANT_COOKIE, "", {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: 0,
      });
      return res;
    }

    // Unslugged /login is never a door of its own — it can't know which
    // district database to authenticate against. Send the caller to their own
    // tenant login when the request names a tenant, else to the base URL.
    //
    // Two things can name it: a session bound to a tenant at sign-in, and the
    // bd-login-tenant cookie the proxy sets on /{slug}/login (which is what
    // carries the district through an OAuth / magic-link round trip, so an
    // auth error bounced back to /login still lands on the right district).
    if (pathname === "/login") {
      const preSession = await sessionIfPresent(req);
      const sessionSlug =
        preSession?.user?.role === "PLATFORM_ADMIN"
          ? null
          : preSession?.user?.tenantSlug ?? null;
      const cookieSlug = req.cookies.get(LOGIN_TENANT_COOKIE)?.value ?? null;
      // Third source: the callbackUrl's own first segment. Slugged protected
      // paths now redirect straight to /{slug}/login, but unslugged ones still
      // arrive here as /login?callbackUrl=/{slug}/..., and that slug is the only
      // thing naming a district on a cold link.
      const slug = resolveTenantlessLoginSlug({
        sessionSlug,
        cookieSlug,
        callbackUrl: req.nextUrl.searchParams.get("callbackUrl"),
      });

      if (slug) {
        // Carry the sign-in context across the hop so the district login page
        // can still show the error and return the user where they were headed.
        const dest = new URL(`/${slug}/login`, origin);
        for (const key of ["callbackUrl", "error"]) {
          const value = req.nextUrl.searchParams.get(key);
          if (value) dest.searchParams.set(key, value);
        }
        return NextResponse.redirect(dest);
      }
      return NextResponse.redirect(new URL(tenantlessFallbackUrl(), origin));
    }
  }

  // In multi-tenant mode, unslugged tenant-scoped paths have no x-tenant-*
  // headers, so the page behind them cannot resolve a tenant. Send them
  // somewhere that can: the caller's own slug, else the deployment's single
  // district, else the base URL. This is redirect-only — tenant-context
  // resolution still never falls back to DEFAULT_TENANT_SLUG (see
  // getTenantContext).
  //
  // /meetings/... is in this list because a meeting id alone cannot identify a
  // tenant: finding its owner would mean scanning every district's database,
  // which the database-per-tenant model forbids. Without the redirect an
  // unslugged /meetings/{id} reached the page with no tenant and rendered
  // demo data to public visitors.
  {
    const needsTenantPrefix =
      pathname === "/archive" ||
      pathname === "/admin" || pathname.startsWith("/admin/") ||
      pathname === "/dashboard" || pathname.startsWith("/dashboard/") ||
      pathname === "/policies" || pathname.startsWith("/policies/") ||
      pathname === "/meetings" || pathname.startsWith("/meetings/");
    if (needsTenantPrefix && isMultiTenant()) {
      // Preserve the query string so deep links survive the hop.
      const search = req.nextUrl.search;
      const preSession = await sessionIfPresent(req);
      if (
        preSession?.user?.tenantSlug &&
        preSession.user.role !== "PLATFORM_ADMIN"
      ) {
        return NextResponse.redirect(
          new URL(`/${preSession.user.tenantSlug}${pathname}${search}`, origin)
        );
      }
      // Deployments that are architecturally multi-tenant but serve exactly one
      // district can name it — that keeps anonymous deep links (a bookmarked or
      // emailed agenda URL) working instead of dumping the visitor on marketing.
      const defaultSlug = defaultTenantSlug();
      if (defaultSlug) {
        return NextResponse.redirect(
          new URL(`/${defaultSlug}${pathname}${search}`, origin)
        );
      }
      return NextResponse.redirect(new URL(tenantlessFallbackUrl(), origin));
    }
  }

  // The no-login demo. It has to be named here or the `/edit` and `/items/`
  // tests below would bounce every visitor to a login page — which is the one
  // thing the demo exists to avoid. Letting it through grants nothing: "demo"
  // is a RESERVED_PATH, so handleTenantRouting never ran for it and no signed
  // x-tenant-* headers exist on the request. Every page under it renders from
  // the browser's own store (src/lib/demo), and its data calls are answered by
  // a fetch shim that never reaches the network. There is no API route tree
  // under /demo for one to reach.
  if (isDemoPath(pathname)) {
    return safeNext();
  }

  // Public routes - always accessible
  if (
    pathname === "/" ||
    pathname === "/login" ||
    pathname === "/archive" ||
    pathname.startsWith("/api/auth") ||
    pathname.startsWith("/api/config/") ||
    // Inbound mail-provider webhooks. Unslugged by construction — the district
    // is carried in the recipient address, not the URL — and authenticated by
    // the provider's request signature rather than by a session, which the
    // route verifies before it parses the body. Listed here so the intent is
    // explicit: a future widening of `isProtected` below must not start
    // bouncing a webhook to a login page it cannot follow.
    pathname.startsWith("/api/inbound/") ||
    // Browsers' CSP violation reports, from every page including anonymous
    // public ones. Logs only; see the route.
    pathname === "/api/csp-report" ||
    pathname === "/api/health" ||
    // First-run setup: refuses once a district exists, and otherwise asks for
    // the platform admin password (src/app/api/setup).
    pathname === "/setup" ||
    pathname === "/api/setup"
  ) {
    // No bd-login-tenant clearing here any more: in multi-tenant mode /login
    // is redirected away above (and now READS that cookie to find the district
    // to forward to), so clearing it would throw away the tenant mid-round-trip.
    // The secret-path rewrite still clears it, which is where it matters —
    // platform-admin sign-in must not be bound to a district database.
    return safeNext();
  }

  // Meeting view pages - accessible without login (for published meetings)
  // But edit pages require auth — decode to prevent %2f encoding bypasses
  const decodedPathname = decodePathStrict(pathname);
  if (decodedPathname === null) {
    return NextResponse.json({ error: "Malformed URL" }, { status: 400 });
  }
  if (decodedPathname.match(/^\/meetings\/[^/]+$/) && !decodedPathname.includes("/edit")) {
    return safeNext();
  }

  // Get session once for all auth checks below
  const session = await sessionIfPresent(req);

  // Protected routes - require authentication
  const isProtected =
    protectedRoutes.some((route) => pathname.startsWith(route)) ||
    pathname.includes("/edit") ||
    pathname.includes("/items/") ||
    pathname.includes("/contribute");

  if (isProtected && !session) {
    // Always the tenant login door. In multi-tenant the /login handler above
    // forwards to the caller's district (or the base URL when none is known);
    // in single-tenant it renders that deployment's district login directly.
    const loginUrl = new URL("/login", origin);
    loginUrl.searchParams.set("callbackUrl", pathname);
    return NextResponse.redirect(loginUrl);
  }

  // Platform admin routes - require PLATFORM_ADMIN role
  if (pathname.startsWith("/platform")) {
    if (!session) {
      // Never point a stranger at the platform door — the operator reaches it
      // by typing PLATFORM_LOGIN_PATH, nothing routes them there.
      return NextResponse.redirect(new URL(tenantlessFallbackUrl(), origin));
    }
    if (session.user.role !== "PLATFORM_ADMIN") {
      return NextResponse.redirect(new URL("/dashboard", origin));
    }
  }

  // Admin routes - require ADMIN or SUPERUSER role
  if (pathname.startsWith("/admin") && session?.user?.role !== "ADMIN" && session?.user?.role !== "SUPERUSER" && session?.user?.role !== "PLATFORM_ADMIN") {
    return NextResponse.redirect(new URL("/dashboard", origin));
  }

  return safeNext();
}

export const config = {
  matcher: [
    // Match all paths except static files, Next.js internals, and /monitoring —
    // the Sentry tunnel (tunnelRoute in next.config.ts). Browser error reports
    // post there; the proxy would otherwise read "monitoring" as a district
    // slug and rate-limit or bounce them.
    //
    // Also the district pages — /{slug}/dashboard, archive, policies, help,
    // meetings/..., admin/..., oauth/consent — for any first segment that is
    // not a RESERVED_PATH (src/lib/auth-tenant.ts; src/lib/proxy-matcher.test.ts
    // keeps the two lists equal). They are served from src/app/[tenant]/, which
    // reads the district from the URL and runs the proxy's checks itself
    // (src/lib/tenant-page-guard.ts). Leaving the proxy out is the point: on
    // Vercel the CDN can then answer a cold load with the page's prerendered
    // shell before any function has started. Still fronted: /{slug} itself,
    // the login and sign-in-link pages (they set the bd-login-tenant cookie),
    // and every /{slug}/api/... route.
    "/((?!_next/static|_next/image|monitoring|favicon.ico|icon.svg|(?!(?:_next|api|admin|login|signup|not-found|suspended|favicon\\.ico|icon\\.svg|dashboard|platform|meetings|archive|help|policies|change-password|contribute|auth|lite|demo|monitoring|oauth|setup)(?:/|$))[a-z0-9][a-z0-9-]*/(?:dashboard|archive|policies|help(?:/.*)?|meetings/.+|admin/.+|oauth/consent)/?$|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|woff|woff2|ttf|eot)$).*)",
  ],
};
