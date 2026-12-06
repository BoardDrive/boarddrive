import { SLUG_RE } from "./auth-tenant";
import { tenantLoginPath } from "./login-redirect";

/**
 * Where a platform-admin session goes when it lands somewhere that is not the
 * platform UI: a district page, the base URL, an unslugged /login.
 *
 * It used to be /platform/tenants, every time. For an operator who is also a
 * district member on the same address, that turned every hiccup — an "Open"
 * overlay expiring, a district database refusing one request, a sign-in that
 * fell back to the platform identity — into being dropped in the platform UI
 * they had not asked for. The rule now: the app is the default, and /platform
 * is reached only by going there (the account menu's "Platform Admin", the
 * platform login path, a /platform URL).
 *
 * So a platform session at a district URL is sent to that district's login
 * page (which shows the district sign-in to a platform session, rather than
 * redirecting it away), and anywhere else to the district it last used, when
 * the browser remembers one (HOME_DISTRICT_COOKIE). An operator with no
 * district, or no remembered one, still lands on /platform: there is no app
 * for them to default to.
 *
 * Signing in at that district door produces the district session
 * (`platformAddressAtDoor`). Nothing here grants anything: it only chooses
 * which page a session already held is shown.
 */

/** The district login page for a platform session at `/{slug}{path}`. */
export function districtDoorFor(slug: string, path: string): string {
  return tenantLoginPath(slug, path);
}

/**
 * Landing for a platform session outside any district URL: the remembered
 * district's door (back to its dashboard), else the platform UI.
 */
export function platformSessionLanding(homeDistrict: string | null | undefined): string {
  const slug = homeDistrict?.toLowerCase();
  if (slug && SLUG_RE.test(slug)) return districtDoorFor(slug, `/${slug}/dashboard`);
  return "/platform/tenants";
}
