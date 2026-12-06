"use client";

import { useMobileNav } from "@/lib/mobile-nav-context";
import { useRole } from "@/lib/role-context";
import { usePathname } from "next/navigation";
import { isChromelessRoute, isPublicArchiveRoute } from "@/lib/chromeless-routes";
import { DEMO_DISTRICT_NAME, isDemoPath } from "@/lib/demo/constants";
import { navPalette, resolveSidebarBg } from "@/lib/nav-theme";

export default function MobileHeader() {
  const { toggle } = useMobileNav();
  const { brandDark, isMultiTenant, districtName: roleDistrictName, role } = useRole();
  const pathname = usePathname();
  const demoMode = isDemoPath(pathname);
  const districtName = demoMode ? DEMO_DISTRICT_NAME : roleDistrictName;
  // Same resolver as the sidebar, so the two never disagree on a colour.
  const effectiveBg = resolveSidebarBg(demoMode ? null : brandDark, isMultiTenant || demoMode);
  const { fg, fgActive } = navPalette(effectiveBg);

  if (pathname.startsWith("/platform")) return null;
  // The agenda viewer is immersive: it hides this header once it hydrates
  // (body.immersive-mode). Not drawing it at all keeps it from covering the
  // top of the agenda until then. Same test NavBar uses for the viewer.
  if (/\/meetings\/[^/]+\/?$/.test(pathname)) return null;
  // Hide on standalone print/share views so the page renders content-only.
  if (/\/quality-review(\/|$)/.test(pathname)) return null;
  // Standalone pages with no district behind them — see chromeless-routes.ts.
  if (isChromelessRoute(pathname)) return null;
  // /archive draws its own header for a PUBLIC visitor — same sidebar-hiding
  // reasoning as isChromelessRoute, but role-dependent.
  if (isPublicArchiveRoute(pathname, role)) return null;

  return (
    <header
      className="fixed top-[var(--banner-offset,0px)] left-0 right-0 z-50 flex items-center gap-2 h-14 px-4 md:hidden mobile-header"
      style={{ background: effectiveBg }}
    >
      <button
        onClick={toggle}
        className="p-2.5 -ml-1 shrink-0 rounded-lg transition-colors"
        style={{ color: fgActive }}
        aria-label="Toggle navigation menu"
      >
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
        </svg>
      </button>
      <div className="flex flex-col justify-center min-w-0">
        <div className="font-bold leading-tight" style={{ fontSize: "0.9375rem", fontFamily: "var(--font-display)", color: fgActive }}>
          BoardDrive
        </div>
        {districtName && (
          <div className="uppercase tracking-widest leading-tight truncate mt-0.5" style={{ fontSize: "0.5625rem", color: fg, letterSpacing: "0.12em", fontFamily: "var(--font-body)" }}>
            {districtName}
          </div>
        )}
      </div>
    </header>
  );
}
