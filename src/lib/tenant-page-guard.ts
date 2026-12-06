/**
 * The proxy's checks, for district pages the proxy does not front.
 *
 * District pages (/{slug}/dashboard, /{slug}/meetings/..., /{slug}/admin/...)
 * are excluded from the proxy matcher (src/proxy.ts) and served from
 * src/app/[tenant]/, so the CDN can answer a cold load with the prerendered
 * shell — the document and the boot loader — before any function runs. What
 * handleTenantRouting did for those paths, each page does here, at request
 * time, through the generated wrapper in src/app/[tenant]/:
 *
 *  - the district exists (else /not-found) and is not suspended (/suspended);
 *  - public paths (isPublicTenantPath): a member of ANOTHER district is sent
 *    to the same path in their own district;
 *  - every other path: signed in (else this district's login, carrying the
 *    path back as callbackUrl), not the platform admin (/platform/tenants), a
 *    member of this district (/login?error=AccessDenied), and clear of
 *    tenantRouteDenial (/{slug}/dashboard).
 *
 * Same outcomes and destinations as the proxy. Two differences:
 *  - It runs after the shell has been sent, so a redirect arrives as Next's
 *    in-document redirect rather than a 307.
 *  - Membership is decided from the full session (auth()), not the proxy's
 *    cookie-only fast path. Pages still re-check against the tenant database
 *    with getAuthUser(), exactly as before.
 */
import { cache } from "react";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { auth } from "./auth";
import { getTenantBySlug } from "./tenant";
import { tenantLoginPath } from "./login-redirect";
import { districtDoorFor } from "./platform-landing";
import { isPublicTenantPath, tenantRouteDenial } from "./tenant-route-guard";
import { SLUG_RE, RESERVED_PATHS } from "./auth-tenant";

type Query = Record<string, string | string[] | undefined>;

function searchString(query: Query): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (Array.isArray(value)) value.forEach((v) => sp.append(key, v));
    else if (value !== undefined) sp.set(key, value);
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

// One session read per request, however many guarded segments render.
const session = cache(() => auth());

/**
 * @param restPath the DECODED tenant-relative path, e.g. "/meetings/abc/edit"
 */
export async function guardTenantPage(slug: string, restPath: string, query: Query): Promise<void> {
  // Request time only — and first, before anything below reads a clock or the
  // session. A page under a Suspense boundary still runs during Next's
  // prerenders; connection() is what keeps this one out of them.
  await connection();

  // A reserved word (/admin/dashboard) is never a district. A redirect, as the
  // proxy answers an unknown slug: by the time this runs the shell has been
  // sent, and a notFound() thrown from the streamed part fails its boundary.
  if (!SLUG_RE.test(slug) || RESERVED_PATHS.has(slug)) redirect("/not-found");

  const tenant = await getTenantBySlug(slug);
  if (!tenant) redirect("/not-found");
  if (tenant.status === "SUSPENDED") redirect("/suspended");

  const s = await session();

  if (isPublicTenantPath(restPath)) {
    // Signed-in users are locked to their own district, even on public pages.
    const own = s?.user?.tenantSlug;
    if (own && own !== slug && s?.user?.role !== "PLATFORM_ADMIN") {
      redirect(`/${own}${restPath}${searchString(query)}`);
    }
    return;
  }

  if (!s?.user) {
    redirect(tenantLoginPath(slug, `/${slug}${restPath}${searchString(query)}`));
  }
  // A platform-admin session goes to this district's login page, not to
  // /platform (src/lib/platform-landing.ts).
  if (s.user.role === "PLATFORM_ADMIN") {
    redirect(districtDoorFor(slug, `/${slug}${restPath}${searchString(query)}`));
  }
  if (s.user.tenantId !== tenant.id) redirect("/login?error=AccessDenied");
  if (tenantRouteDenial(restPath, s.user.role)) redirect(`/${slug}/dashboard`);
}
