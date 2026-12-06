/**
 * Routes that render without the app's chrome.
 *
 * <AppShell> lives in the ROOT layout, so every route gets the sidebar, the
 * mobile header and the sidebar-width margin whether or not it has any use for
 * them. Most pages do. A few are standalone surfaces that predate — or sit
 * outside — a signed-in district, and for those the chrome is not just noise:
 * the sidebar navigates a district this visitor does not belong to yet.
 *
 * Shared by <NavBar> and <MobileHeader> so the two cannot drift into a state
 * where one hides and the other does not, in the same spirit as RESERVED_PATHS
 * in auth-tenant.ts.
 *
 * Note that /platform is NOT here. It renders its own sidebar of its own width,
 * so it wants the margin it already gets; NavBar has a separate early return
 * for it.
 */
import { normalizeAppPath } from "@/lib/route-skeleton";

/**
 * Signup runs before the visitor has a district at all — there is nothing for
 * a sidebar to link to, and the district-branded chrome would be showing them
 * someone else's colours.
 *
 * usePathname() returns the rewritten path, so a tenant prefix never appears
 * here; /signup is a RESERVED_PATH and can never be a district slug.
 *
 * The demo has no district and no session; AppShell still draws the real
 * sidebar with inert links, and mounts the full-width Demo strip so fixed
 * chrome clears it via `--banner-offset`. See src/app/demo/demo-chrome.tsx
 * and src/components/demo-banner.tsx.
 */
export function isChromelessRoute(pathname: string): boolean {
  // /setup (first-run setup of a self-hosted install) for the same reason.
  return pathname === "/signup" || pathname.startsWith("/signup/") || pathname === "/setup";
}

/**
 * /archive draws its own header (title, search, translate control, a Sign In
 * link) once a visitor has no session, so the sidebar's already-filtered
 * PUBLIC nav — just the Archive item — has nothing left to offer. Unlike
 * isChromelessRoute this needs the visitor's role, which the root layout's
 * pre-session boot skeleton does not have; kept as a separate export so that
 * check can stay pathname-only and correct before a session is resolved.
 *
 * Unlike /signup, /archive IS reached through a tenant-slugged URL, and
 * usePathname() reports the pre-rewrite path — slug and all (e.g.
 * "/riverbend/archive") — so this normalizes off the leading slug segment the
 * same way getRouteSkeletonKind() does, rather than comparing pathname as-is.
 */
export function isPublicArchiveRoute(pathname: string, role: string): boolean {
  return normalizeAppPath(pathname) === "/archive" && role === "PUBLIC";
}
