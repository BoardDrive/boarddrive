"use client";

import { useState, useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOut } from "next-auth/react";
import { clearAttachmentServiceWorkerCache } from "@/lib/attachment-prefetch";

const PRIMARY_WIDTH = 210;

const navItems = [
  {
    href: "/platform/tenants",
    label: "Districts",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M3 21h18M5 21V7l7-4 7 4v14M9 9h1m-1 4h1m-1 4h1m4-8h1m-1 4h1m-1 4h1" />
      </svg>
    ),
  },
  {
    href: "/platform/users",
    label: "Users",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
      </svg>
    ),
  },
  {
    href: "/platform/billing",
    label: "Billing",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <rect x="2" y="5" width="20" height="14" rx="2" />
        <path d="M2 10h20" />
      </svg>
    ),
  },
  {
    href: "/platform/rewards",
    label: "Gift Cards",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <rect x="3" y="8" width="18" height="13" rx="2" />
        <path d="M12 8v13M3 12h18M12 8c-1.5-3-5-3.5-5-1.5S10 8 12 8zm0 0c1.5-3 5-3.5 5-1.5S14 8 12 8z" />
      </svg>
    ),
  },
  {
    href: "/platform/review",
    label: "Review",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z" />
        <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 10.5h6M10.5 7.5v6" />
      </svg>
    ),
  },
  {
    href: "/platform/settings",
    label: "Settings",
    icon: (
      <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
        <circle cx="12" cy="12" r="3" />
        <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z" />
      </svg>
    ),
  },
];

interface PlatformNavProps {
  user: {
    name: string;
    email: string;
    image: string | null;
  };
  dbName?: string;
}

export default function PlatformNav({ user, dbName }: PlatformNavProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  // Sign-out ends in a full page load. The ref refuses a same-tick second click
  // (state alone lets it through); the flag stays set once the navigation is
  // under way and only clears if something threw first.
  const [signingOut, setSigningOut] = useState(false);
  const signingOutRef = useRef(false);

  useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const sidebarBg = "var(--primary-900, #1F3263)";
  const fg = "rgba(255,255,255,0.65)";
  const fgActive = "#ffffff";
  const activeBg = "rgba(255,255,255,0.13)";
  const activeBoxShadow = undefined;
  const dividerColor = "rgba(255,255,255,0.1)";
  const hoverClass = "hover:bg-white/8";

  const navLinkClass = (active: boolean) =>
    `flex items-center gap-3 px-3 py-2.5 rounded-lg transition-colors relative ${
      active ? "" : hoverClass
    }`;

  return (
    <>
      {/* Mobile top bar */}
      <div
        className="md:hidden fixed top-0 left-0 right-0 z-30 flex items-center gap-3 px-4 h-14 shrink-0"
        style={{ background: sidebarBg }}
      >
        <button
          onClick={() => setMobileOpen(true)}
          className="p-1.5 rounded-lg transition-colors shrink-0"
          style={{ color: fgActive }}
          aria-label="Open navigation"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 6.75h16.5M3.75 12h16.5m-16.5 5.25h16.5" />
          </svg>
        </button>
        <div className="min-w-0">
          <div
            className="font-bold leading-tight"
            style={{ fontFamily: "var(--font-display)", fontSize: "0.9375rem", color: fgActive }}
          >
            BoardDrive
          </div>
          <div
            className="uppercase tracking-widest leading-tight"
            style={{ fontSize: "0.5625rem", color: fg, letterSpacing: "0.12em" }}
          >
            Platform Admin
          </div>
        </div>
      </div>

      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-black/50"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`flex flex-col h-screen fixed md:relative top-0 left-0 z-50 transition-transform duration-300 ease-in-out md:transition-none md:translate-x-0 ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        }`}
        style={{ width: `${PRIMARY_WIDTH}px`, background: sidebarBg }}
        role="banner"
      >
        {/* Logo + mobile close button */}
        <div className="px-4 pt-5 pb-5 flex items-start justify-between gap-2">
          <Link href="/platform/tenants" className="flex items-center gap-3 min-w-0">
            <div className="min-w-0">
              <div
                className="font-bold leading-tight"
                style={{ fontFamily: "var(--font-display)", fontSize: "0.9375rem", color: fgActive }}
              >
                BoardDrive
              </div>
              <div
                className="uppercase tracking-widest leading-tight"
                style={{
                  fontSize: "0.5625rem",
                  color: fg,
                  letterSpacing: "0.12em",
                  fontFamily: "var(--font-body)",
                  whiteSpace: "normal",
                }}
              >
                Platform Admin
              </div>
              {dbName && (
                <div
                  className="truncate leading-tight mt-1"
                  title={dbName}
                  style={{ fontSize: "0.75rem", color: fg, opacity: 0.7, fontFamily: "var(--font-body)" }}
                >
                  {dbName}
                </div>
              )}
            </div>
          </Link>
          <button
            className="md:hidden p-1.5 rounded-lg transition-colors shrink-0 mt-0.5"
            onClick={() => setMobileOpen(false)}
            style={{ color: fg }}
            aria-label="Close navigation"
          >
            <svg className="w-4.5 h-4.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        {/* Nav */}
        <nav className="flex-1 px-3 space-y-0.5 overflow-y-auto" aria-label="Platform navigation">
          {navItems.map((item) => {
            const active =
              pathname === item.href || pathname.startsWith(item.href + "/");
            return (
              <Link
                key={item.href}
                href={item.href}
                className={navLinkClass(active)}
                style={{
                  fontSize: "0.9rem",
                  background: active ? activeBg : undefined,
                  boxShadow: active ? activeBoxShadow : undefined,
                  color: active ? fgActive : fg,
                }}
              >
                {active && (
                  <span
                    className="absolute left-0 top-2 bottom-2 w-0.5 rounded-full"
                    style={{ background: "var(--brand-accent, #FFB92A)" }}
                  />
                )}
                <span style={{ color: active ? fgActive : fg }}>{item.icon}</span>
                <span className="font-medium">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        {/* Bottom: Account card + Sign Out */}
        <div
          className="px-3 pb-3 pt-2 space-y-0.5"
          style={{ borderTop: `1px solid ${dividerColor}` }}
        >
          <div
            className="rounded-xl overflow-hidden"
            style={{ border: `1px solid ${dividerColor}` }}
          >
            <div className="flex items-center gap-2.5 px-3 py-2.5">
              {user.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={user.image}
                  alt={user.name}
                  className="w-[18px] h-[18px] rounded-full shrink-0 object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <div
                  className="w-[18px] h-[18px] rounded-full shrink-0 flex items-center justify-center font-semibold"
                  style={{ background: "rgba(255,255,255,0.15)", color: "white", fontSize: "0.625rem" }}
                >
                  {user.name?.charAt(0).toUpperCase() ?? "?"}
                </div>
              )}
              <div className="flex flex-col min-w-0">
                <span className="font-medium truncate" style={{ fontSize: "0.9rem", color: fg }}>
                  {user.name || user.email}
                </span>
                <span className="truncate" style={{ fontSize: "0.72rem", color: fg, opacity: 0.6 }}>
                  {user.email}
                </span>
              </div>
            </div>
            <div style={{ height: "1px", background: dividerColor }} />
            <button
              onClick={async () => {
                if (signingOutRef.current) return;
                signingOutRef.current = true;
                setSigningOut(true);
                try {
                  await clearAttachmentServiceWorkerCache();
                  await signOut({ callbackUrl: "/login" });
                } catch (err) {
                  console.error("[sign-out] failed:", err);
                  signingOutRef.current = false;
                  setSigningOut(false);
                }
              }}
              disabled={signingOut}
              aria-busy={signingOut}
              className={`flex items-center gap-2.5 px-3 py-2.5 transition-colors ${hoverClass} w-full text-left disabled:opacity-70`}
              style={{ fontSize: "0.9rem", color: fg }}
            >
              <span style={{ color: fg }}>
                {signingOut ? (
                  <Loader2 className="w-[18px] h-[18px] animate-spin" strokeWidth={1.75} aria-hidden />
                ) : (
                <svg className="w-[18px] h-[18px]" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.75">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 9V5.25A2.25 2.25 0 0013.5 3h-6a2.25 2.25 0 00-2.25 2.25v13.5A2.25 2.25 0 007.5 21h6a2.25 2.25 0 002.25-2.25V15M12 9l-3 3m0 0l3 3m-3-3h12.75" />
                </svg>
                )}
              </span>
              <span className="font-medium">{signingOut ? "Signing out…" : "Sign Out"}</span>
            </button>
          </div>
        </div>
      </aside>
    </>
  );
}
