/**
 * Where the bare root (`/`) sends a visitor on a deployment with
 * DEFAULT_TENANT_SLUG set.
 *
 * It used to always answer `/{default}/`, and the proxy then redirected again
 * from there: a member of the district went on to `/{slug}/dashboard`, and a
 * member of another district was bounced to `/{their slug}/` and then to their
 * dashboard. Each hop is a full round trip through the proxy, and on a cold
 * instance each one cost seconds before anything reached the screen (on
 * 2026-11-03, `/` took 4.3 s and `/lhs` another 1.5 s before the dashboard
 * request even started).
 *
 * This answers the end of that chain in one hop, from the session the proxy
 * already reads. It decides nothing the chain did not: the destination's own
 * proxy pass still verifies membership against the district (tenantId), and a
 * claim that turns out wrong lands exactly where it did before — on that
 * check's login or AccessDenied redirect.
 */
import { SLUG_RE } from "./auth-tenant";
import type { ProxySession } from "./proxy-session";

/**
 * The service worker's pass-through marker. Keep in sync with public/sw.js,
 * public/boot-loader.html and src/components/boot-param-cleanup.tsx.
 */
export const BOOT_PARAM = "__bd_boot";

export function rootRedirectPath(defaultSlug: string, session: ProxySession | null): string {
  const role = session?.user?.role;
  const slug = session?.user?.tenantSlug;
  // The platform admin is not scoped to a district; they keep today's landing.
  if (!slug || !SLUG_RE.test(slug) || role === "PLATFORM_ADMIN") {
    return `/${defaultSlug}/`;
  }
  // READER has no dashboard; their district's bare path is the public archive.
  if (!role || role === "READER") return `/${slug}/`;
  return `/${slug}/dashboard`;
}
