/**
 * Everything in the app's chrome that needs a database round trip.
 *
 * Split out of the root layout so it can sit behind a Suspense boundary. The
 * root layout is now synchronous: it emits <html>/<head>/<body> and a boot
 * skeleton immediately, and this component streams in behind it once the
 * session, the district's branding and its capability toggles have resolved.
 *
 * Before the split, every one of those reads sat in front of the FIRST BYTE of
 * every page. Route-level `loading.tsx` files could not help — they live below
 * the root layout, so nothing they render can reach the browser until the
 * layout itself has finished awaiting. Typing /{slug} and pressing enter meant
 * a blank window for as long as the reads took.
 *
 * Provider stack (outermost → innermost):
 *   SessionProvider  — NextAuth session for client components
 *   RoleProvider     — Exposes user role, district name, and branding to the component tree
 *   DownloadProvider — App-level download manager so downloads survive navigation
 *   MobileNavProvider — Manages mobile sidebar open/close state
 *
 * Branding (sidebar color, accent, logo) is loaded from the `settings` DB table
 * and injected as CSS custom properties (--brand-dark, --brand-accent) so all
 * components can reference them without prop drilling.
 */
import { brandLogoSrc } from "@/lib/brand-logo";
import { auth } from "@/lib/auth";
import { RoleProvider } from "@/lib/role-context";
import { isValidDelayHours } from "@/lib/public-visibility";
import { MobileNavProvider } from "@/lib/mobile-nav-context";
import { DownloadProvider } from "@/lib/download-context";
import { AiReviewProvider } from "@/lib/ai-review-context";
import { LeftDockProvider } from "@/lib/left-dock-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import NavBar from "@/components/nav-bar";
import MobileHeader from "@/components/mobile-header";
import type { Role } from "@/lib/types";
import { getDistrictName } from "@/lib/db/queries";
import PreviewBanner from "@/components/preview-banner";
import DemoBannerGate from "@/components/demo-banner-gate";
import ImpersonationBanner from "@/components/impersonation-banner";
import { SessionProvider } from "@/components/session-provider";
import NavigationProgress from "@/components/navigation-progress";
import NavHistoryTracker from "@/components/nav-history-tracker";
import RouteTransitionOverlay from "@/components/route-transition-overlay";
import TenantDataFreshness from "@/components/tenant-data-freshness";
import ReturnWarmup from "@/components/return-warmup";
import ServiceWorkerRemoval from "@/components/service-worker-removal";
import QualityReviewMount from "@/components/quality-review-mount";
import HelpMount from "@/components/help-mount";
import MeetingGuideMount from "@/components/meeting-guide-mount";
import { MeetingGuideProvider } from "@/lib/meeting-guide-context";
import { HelpProvider } from "@/lib/help-context";
import CommandMount from "@/components/command-mount";
import { CommandProvider } from "@/lib/command-context";
import SettingsModalMount from "@/components/settings-modal-mount";
import DriveConnectMount from "@/components/drive-connect-mount";
import { DownloadDock } from "@/components/download-tiles";
import { SettingsModalProvider } from "@/lib/settings-modal-context";
import { getTenantSetting, getTenantSettings, getPlatformSetting } from "@/lib/settings";
import { TIME_ZONE_SETTING_KEY, resolveTimeZone } from "@/lib/time-zones";
import { featureEnabled } from "@/lib/features-server";
import { resolvePlatformSwitch } from "@/lib/platform-switch";
import { bannerOffset } from "@/lib/banners";
import { proEnabled } from "@/lib/config";
import { isMultiTenant } from "@/lib/deployment";
import { isDemoPath } from "@/lib/demo/constants";
import { resolveSidebarBg, sidebarTint } from "@/lib/nav-theme";
import type { TenantContext } from "@/lib/tenant";
import { headers } from "next/headers";

// Keep in sync with the `--brand-*` defaults on `:root` in globals.css, which
// are what the boot skeleton paints with before this component resolves. The
// sidebar's default lives in nav-theme (NAV_DEFAULT_BG).
const DEFAULT_BRAND_ACCENT = "#FFB92A";

export default async function AppShell({
  tenantCtx,
  children,
}: {
  /** Resolved by the root layout, which needs it before this boundary. */
  tenantCtx: TenantContext;
  children: React.ReactNode;
}) {
  const currentTenantId = tenantCtx.id;

  // One round trip for everything this shell reads out of the settings table.
  //
  // These used to be five separate awaits (districtName, three brand keys, and
  // the capability toggle behind featureEnabled) — five Neon round trips
  // against a table with a handful of rows. Batching primes the shared
  // settings cache, so the calls below still read exactly what they always
  // read; they just find it there.
  //
  // `aiEnabled` rides along because featureEnabled() consults it for any
  // capability marked requiresAi, and a sixth round trip to answer a boolean
  // is the same waste as the first five.
  const SHELL_SETTING_KEYS = [
    "districtName",
    "brandDark",
    "brandAccent",
    "brandLogo",
    "libraryEnabled",
    "aiEnabled",
    TIME_ZONE_SETTING_KEY,
    "publicViewDelayHours",
  ];

  // Overlapped with auth() rather than awaited before it — the two touch
  // different databases and neither needs the other's answer.
  const [session] = await Promise.all([
    auth(),
    currentTenantId
      ? getTenantSettings(SHELL_SETTING_KEYS, currentTenantId).catch(() => undefined)
      : Promise.resolve(),
  ]);

  const brand = (key: string) =>
    currentTenantId ? getTenantSetting(key, currentTenantId) : getPlatformSetting(key);

  // Every read below now resolves out of the cache the batch above primed
  // (except on the platform-settings fallback path, which has no tenant).
  const [districtName, brandDark, brandAccent, brandLogo, libraryEnabled, storedTimeZone, storedDelay] =
    await Promise.all([
      getDistrictName().catch(() => null),
      brand("brandDark").catch(() => null),
      brand("brandAccent").catch(() => null),
      brand("brandLogo").catch(() => null),
      // Resolved once here so the sidebar entry, the Library page and the
      // /api/policies guard all read the same answer. `featureEnabled` folds
      // in the plan floor and the master AI switch, and fails closed.
      featureEnabled("libraryEnabled", {
        tenantId: currentTenantId,
        plan: tenantCtx.plan,
      }).catch(() => false),
      // Primed by the batch above. Every recorded vote time on every page
      // renders through this, so it is resolved once here rather than fetched
      // per grid.
      brand(TIME_ZONE_SETTING_KEY).catch(() => null),
      // Primed by the batch above; drives the embargo bar under published tiles.
      brand("publicViewDelayHours").catch(() => null),
    ]);
  const parsedDelay = Number(storedDelay ?? "0");
  const publicViewDelayHours = isValidDelayHours(parsedDelay) ? parsedDelay : 0;
  const plan = tenantCtx.plan;
  const headerTenantSlug = tenantCtx.slug;
  // Fall back to the slug cached in the session JWT when the proxy header isn't present
  // (e.g. when navigating directly to /dashboard without the slug prefix).
  // Prefer the proxy header even for PLATFORM_ADMIN — if they're somehow on a
  // /{slug}/... URL, client fetches still need the prefix so x-tenant-id is set.
  // Only null out when there is no tenant in the request at all (platform UI).
  const isPlatformAdmin = session?.user?.role === "PLATFORM_ADMIN";
  const tenantSlug = headerTenantSlug
    ?? (isPlatformAdmin ? null : (session?.user?.tenantSlug ?? null));
  const user = session?.user
    ? {
        id: session.user.id,
        name: session.user.name ?? "",
        email: session.user.email ?? "",
        image: session.user.image,
        role: (session.user.role ?? "PUBLIC") as Role,
        mustChangePassword: session.user.mustChangePassword === true,
      }
    : null;

  // The one operator whose district account carries PLATFORM_ADMIN_EMAIL: offer
  // the sidebar switch into /platform. Resolves to null (before reading any
  // setting) for every other session, which is all of them.
  const impersonator = session?.user?.impersonator ?? null;
  const platformSwitch = await resolvePlatformSwitch({
    email: session?.user?.email,
    role: user?.role,
    impersonatorEmail: impersonator?.email,
  }).catch(() => null);

  // Every overlay gets the banner EXCEPT the platform admin working in their
  // own district ("return"), where the sidebar entry carries the same message
  // without a bar across the top of every page. Banners sit in flow, so the
  // fixed chrome clears them via --banner-offset (src/lib/banners.ts).
  const showImpersonationBanner = !!impersonator && platformSwitch !== "return";
  // /demo is a RESERVED_PATH, so x-route-path is the browser path as-is.
  const routePath = (await headers()).get("x-route-path") ?? "";
  const showDemoBanner = isDemoPath(routePath);
  const offset = bannerOffset({
    impersonating: showImpersonationBanner,
    demo: showDemoBanner,
  });

  // Platform admins are not scoped to any tenant — strip all tenant-specific
  // branding so visiting a tenant URL doesn't bleed that tenant's colors/name
  // into the platform UI.
  const effectiveDistrictName = isPlatformAdmin ? null : districtName;
  const effectiveBrandDark = isPlatformAdmin ? null : brandDark;
  const effectiveBrandAccent = isPlatformAdmin ? null : brandAccent;
  // A URL, not the stored data URL itself — see src/lib/brand-logo.ts.
  const effectiveBrandLogo = isPlatformAdmin ? null : brandLogoSrc(brandLogo, tenantSlug);

  // Resolved once here, so every sidebar below (and --brand-dark) agrees on
  // what a stored value means — see resolveSidebarBg.
  const dark = resolveSidebarBg(effectiveBrandDark, isMultiTenant());
  const accent = effectiveBrandAccent || DEFAULT_BRAND_ACCENT;

  return (
    <>
      {/* The district's real colors, overriding the `:root` defaults in
          globals.css. This used to live in <head>, which meant the whole
          document waited on a settings read to emit two hex values. It is
          emitted here instead, ahead of every element that reads it — the
          boot skeleton is deliberately neutral, so nothing branded is on
          screen to change color when this arrives. */}
      <style>{`:root { --brand-dark: ${dark}; --brand-accent: ${accent}; --nav-tint: ${sidebarTint(dark)}; --banner-offset: ${offset}px; }`}</style>
      {/* The session is passed, not refetched.
          NextAuth's SessionProvider fetches `/api/auth/session` on mount when
          it is given no session — a full serverless invocation that rebuilds
          the NextAuth config (a control-DB settings read) and re-runs the jwt
          callback, to arrive at the object `auth()` already resolved a few
          lines above. `refetchOnWindowFocus` then repeated it on every tab
          focus. Nothing in the app calls `useSession` (the three
          `next-auth/react` imports are all `signIn`/`signOut`, which are plain
          functions and need no provider), so every one of those requests was
          answering a question no component asked. */}
      <SessionProvider session={session} refetchOnWindowFocus={false} refetchInterval={0}>
      <PreviewBanner />
      <DemoBannerGate impersonating={showImpersonationBanner} />
      {showImpersonationBanner && impersonator && (
        <ImpersonationBanner
          targetName={session?.user?.name || session?.user?.email || "user"}
          actorLabel={impersonator.name || impersonator.email}
          returnPath={impersonator.returnPath ?? "/platform/users"}
        />
      )}
      <RoleProvider user={user} plan={plan} isProEnabled={proEnabled(plan)} isMultiTenant={isMultiTenant()} districtName={effectiveDistrictName} timeZone={resolveTimeZone(storedTimeZone)} publicViewDelayHours={publicViewDelayHours} brandLogo={effectiveBrandLogo} brandDark={dark} tenantSlug={tenantSlug} isLibraryEnabled={libraryEnabled === true} platformSwitch={platformSwitch}>
        <DownloadProvider>
        <AiReviewProvider>
        <LeftDockProvider>
        <MobileNavProvider>
        <HelpProvider>
        <MeetingGuideProvider>
        <CommandProvider>
        <SettingsModalProvider>
        <TooltipProvider delayDuration={200}>
          <a href="#main-content" className="skip-to-content">
            Skip to main content
          </a>
          <NavigationProgress />
          <NavHistoryTracker />
          <MobileHeader />
          <NavBar />
          {/* overflow-x: clip (not hidden) — clip prevents horizontal overflow
              without establishing a scroll container, so `position: sticky`
              descendants (e.g. minutes-review section headers) stick to the
              viewport instead of a non-scrolling ancestor. */}
          <main
            id="main-content"
            role="main"
            className="relative overflow-x-clip pt-14 md:pt-0"
          >
            <RouteTransitionOverlay />
            <TenantDataFreshness />
            <ReturnWarmup />
            <ServiceWorkerRemoval />
            <div data-route-page>{children}</div>
          </main>
          <QualityReviewMount />
          <HelpMount />
          <MeetingGuideMount />
          <CommandMount />
          <SettingsModalMount />
          {/* Beside the settings modal, never inside it — see DriveConnectMount. */}
          <DriveConnectMount />
          <DownloadDock />
        </TooltipProvider>
        </SettingsModalProvider>
        </CommandProvider>
        </MeetingGuideProvider>
        </HelpProvider>
        </MobileNavProvider>
        </LeftDockProvider>
        </AiReviewProvider>
        </DownloadProvider>
      </RoleProvider>
      </SessionProvider>
    </>
  );
}
