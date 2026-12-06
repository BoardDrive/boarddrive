"use client";

import dynamic from "next/dynamic";

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { isChromelessRoute, isPublicArchiveRoute } from "@/lib/chromeless-routes";
import { railDatesStayFolded } from "@/lib/nav-rail-crowding";
import {
  DEMO_BRAND_LOGO,
  DEMO_DISTRICT_NAME,
  DEMO_SLUG,
  isDemoPath,
} from "@/lib/demo/constants";
import { DEMO_USER } from "@/lib/demo/user";
import { demoFeatureForPath, showDemoNotice } from "@/lib/demo/notice";
import { signOutToLogin } from "@/lib/sign-out";
import { navPalette, NAV_PRIMARY_WIDTH, resolveSidebarBg } from "@/lib/nav-theme";
import {
  Archive,
  ArrowLeft,
  BookText,
  Settings as SettingsIcon,
  HelpCircle,
  Wand2,
  LogOut,
  LogIn,
  Loader2,
  ChevronDown,
  ShieldCheck,
  Plug,
  PhoneCall,
  KeyRound,
} from "lucide-react";
import { CollapseChevronButton } from "./collapse-chevron-button";
import ChangePasswordDialog from "./change-password-dialog";
import { RailLabel, PanelRailButton, NAV_INERT_OPACITY } from "./nav-rail-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
// Rendered only when `platformSwitch` is set, which the server resolves to null
// for every session except the one operator whose district account carries
// PLATFORM_ADMIN_EMAIL. Static, it put its Radix Dialog tree and next-auth/react
// in the sidebar chunk every user downloads; dynamic, the chunk is requested
// only when that operator's nav actually renders it.
const PlatformAdminSwitch = dynamic(() => import("./platform-admin-switch"), {
  ssr: false,
});
// Same reasoning: only board members and admins on a deployment with the MCP
// connector switched on ever open it.
const McpConnectorDialog = dynamic(() => import("./mcp-connector-dialog"), {
  ssr: false,
});
// And again: only superusers on a deployment with feature-request calls on.
const FeatureRequestCallDialog = dynamic(() => import("./feature-request-call-dialog"), {
  ssr: false,
});
import { endSelfOverlay } from "@/lib/platform-return";
import { useRole } from "@/lib/role-context";
import { useMobileNav } from "@/lib/mobile-nav-context";
import { useAgendaEditWarmup, agendaEditWarmupProps } from "@/lib/use-meeting-edit-prefetch";
import { getLastTenantDataMutationAt } from "@/lib/tenant-data-freshness";
import { knownMeetingDate, rememberMeetingDate } from "@/lib/known-meeting-dates";
import FontSizeControl from "./font-size-control";
import { HOVER_LIFT } from "@/components/ui/button";
import { AiReviewTiles } from "./ai-review-tile";
import {
  EDGE_TAB_RAIL_GUTTER,
  EDGE_TAB_RAIL_WIDTH,
  EDGE_TAB_TOP_PX,
  NAV_RAIL_WIDTH,
  SIDE_RAIL_HOST_ID,
} from "@/lib/ai-review-context";
import { LEFT_DOCK_SHELL_PAD } from "@/lib/use-left-dock-push";
import { useLeftDock } from "@/lib/left-dock-context";
import { useHelp } from "@/lib/help-context";
import { useCommandPanel } from "@/lib/command-context";
import { useSettingsModal } from "@/lib/settings-modal-context";
import { warmSettingsModal } from "@/components/settings-modal-loader";
import { cn } from "@/lib/utils";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { NavLayoutGridIcon } from "@/components/ui/layout-grid-icon";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { getPublicConfig } from "@/lib/public-config";
import { HelpRewardNavCard } from "@/components/help-reward-nav-card";
import { compareMeetingsChronologically } from "@/lib/meeting-time-order";

const PRIMARY_WIDTH = NAV_PRIMARY_WIDTH;

// Meeting sub-pages that belong to the agenda-editing workflow. On these the
// sidebar highlights the meeting itself — its date under Dashboard or Archive,
// whichever bucket the date falls in — instead of lighting up Archive as if
// the reader were browsing published agendas. They're all launched from the
// edit page's Tools menu.
//
// `minutes-review` is in here despite running after the meeting: the minutes
// editor is somewhere you work ON a meeting, the same as the agenda editor, so
// the sidebar should say which meeting rather than which list it came from.
const EDIT_CONTEXT_RE =
  /\/meetings\/([^/]+)\/(edit|items|summary-maker|podcast|minutes-review)/;

type SidebarFeedData = {
  upcoming: Array<{ id: string; title: string; date: string }>;
  archived: Array<{ id: string; title: string; date: string }>;
};

/**
 * Module-level caches (not component state) so they survive the remounts a
 * pathname change causes and are shared across every NavBar instance in a
 * tab. Keyed by tenant prefix so switching districts (platform-admin
 * impersonation) never serves one tenant's data under another's key.
 *
 * The sidebar feed used to refetch on every navigation — one serverless
 * invocation + auth DB read per page change. 5 minutes is long enough to
 * absorb a session's worth of clicking around, short enough that a schedule
 * created elsewhere still shows up soon; the mutation check below closes the
 * gap for writes made from this session (creating/publishing a meeting).
 */
const SIDEBAR_FEED_TTL_MS = 5 * 60 * 1000;
const sidebarFeedCache = new Map<string, { data: SidebarFeedData; fetchedAt: number }>();

/**
 * /api/config/public's commandBarEnabled flag effectively never changes
 * mid-session, so this cache has no TTL — once fetched for a prefix it is
 * reused for the rest of the session (a full reload re-fetches).
 */
const configPublicCache = new Map<
  string,
  { commandBarEnabled: boolean; mcpConnectorEnabled: boolean; featureRequestCallEnabled: boolean }
>();

const navItems = [
  {
    href: "/dashboard",
    label: "Dashboard",
    icon: <NavLayoutGridIcon />,
    requiresAuth: true,
    adminOnly: false,
  },
  {
    href: "/archive",
    label: "Archive",
    icon: (
      <Archive className="nav-icon nav-icon-archive size-5" strokeWidth={1.75} />
    ),
    requiresAuth: false,
    adminOnly: false,
  },
  {
    // Board policy library. Any signed-in member can search it; only a
    // SUPERUSER can add or remove documents (enforced on the page and in the
    // API, not here).
    href: "/policies",
    label: "Library",
    icon: (
      <BookText className="nav-icon nav-icon-library size-5" strokeWidth={1.75} />
    ),
    requiresAuth: true,
    adminOnly: false,
    proOnly: true,
    // Also behind the district's own Library switch — without this the entry
    // would link straight to a page that redirects to the dashboard.
    libraryOnly: true,
  },
  {
    href: "/admin/settings/meeting",
    label: "Settings",
    adminPattern: "/admin/",
    icon: (
      <SettingsIcon className="nav-icon nav-icon-settings size-5" strokeWidth={1.75} />
    ),
    requiresAuth: true,
    adminOnly: true,
  },
];

// Signs out to the user's OWN district login (`/{slug}/login`), not the bare
// `/login` — see src/lib/sign-out.ts for why that distinction matters. Aliased
// rather than renamed at the call sites to keep this diff to the extraction.
const signOut = signOutToLogin;

/**
 * A nav entry whose destination the demo doesn't have — Dashboard, Archive
 * and Settings in the /demo chrome, where the sidebar is drawn so the app
 * looks like itself.
 *
 * Dimmed, so a sighted visitor can tell it apart from the meeting shortcuts
 * (which are real demo pages). A click raises the demo's "isn't in the demo"
 * dialog — the same one every other dead end raises — rather than doing
 * nothing, which visitors read as a broken button.
 *
 * Whatever the caller passes for `color` still decides the hue (the sidebar's
 * palette flips with the district's brand darkness), and the opacity rides on
 * top of it — so this reads as dimmed against a light nav and a dark one
 * without either needing its own value.
 */
function InertNavTarget({
  className,
  style,
  feature,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  /** Names the destination in the dialog: "The dashboard". */
  feature: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title="Not part of the demo"
      className={className}
      style={{
        ...style,
        opacity: NAV_INERT_OPACITY,
        background: "transparent",
        border: "none",
        cursor: "pointer",
      }}
      onClick={() => showDemoNotice({ kind: "elsewhere", feature })}
    >
      {children}
    </button>
  );
}

export default function NavBar() {
  const pathname = usePathname();
  const demoMode = isDemoPath(pathname);
  const roleCtx = useRole();
  // The demo sits outside every district session, so AppShell's RoleProvider
  // has no user/tenant. Borrow the seeded identity so the real sidebar can
  // paint — every target below is inert when demoMode is on.
  const role = demoMode ? DEMO_USER.role : roleCtx.role;
  const isProEnabled = demoMode ? false : roleCtx.isProEnabled;
  const user = demoMode ? DEMO_USER : roleCtx.user;
  const districtName = demoMode ? DEMO_DISTRICT_NAME : roleCtx.districtName;
  const brandLogo = demoMode ? DEMO_BRAND_LOGO : roleCtx.brandLogo;
  const brandDark = demoMode ? null : roleCtx.brandDark;
  const tenantSlug = demoMode ? DEMO_SLUG : roleCtx.tenantSlug;
  const isMultiTenant = demoMode ? true : roleCtx.isMultiTenant;
  const isLibraryEnabled = demoMode ? false : roleCtx.isLibraryEnabled;
  const platformSwitch = demoMode ? null : roleCtx.platformSwitch;
  // Set by the account dropdown's Platform Admin item; read by the dialog
  // rendered outside the menu (see PlatformAdminSwitch).
  const [platformSwitchRequested, setPlatformSwitchRequested] = useState(false);
  // The account menu is controlled so Platform Admin / Sign Out can keep it open
  // (preventDefault on select) and show their own progress: both end in a full
  // page load, and a menu that closes on click leaves nothing to say it worked.
  // The ref is the single-flight guard (state alone lets a same-tick double
  // click through); `accountBusy` is what the items draw.
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [accountBusy, setAccountBusy] = useState<"platform" | "signout" | null>(null);
  const accountBusyRef = useRef(false);
  // The AI assistant connector (src/lib/mcp): offered from /api/config/public,
  // its dialog rendered outside the menu for the same reason.
  const [mcpConnectorEnabled, setMcpConnectorEnabled] = useState(false);
  const [mcpDialogOpen, setMcpDialogOpen] = useState(false);
  const [featureRequestCallEnabled, setFeatureRequestCallEnabled] = useState(false);
  const [featureRequestDialogOpen, setFeatureRequestDialogOpen] = useState(false);
  // Account menu → Change password. Rendered outside the menu, like the others.
  const [passwordDialogOpen, setPasswordDialogOpen] = useState(false);
  // An admin set this person's password: they choose their own before going on.
  const mustChangePassword = !demoMode && roleCtx.user?.mustChangePassword === true;
  const [sidebarBg, setSidebarBg] = useState(
    resolveSidebarBg(brandDark, isMultiTenant),
  );
  const [, setBrandName] = useState("BOARDDRIVE");
  useEffect(() => {
    const hostname = window.location.hostname;
    if (!hostname.endsWith("boarddrive.com") && hostname !== "localhost") {
      const parts = hostname.split(".");
      setBrandName((parts[parts.length - 2] ?? parts[0]).toUpperCase());
    }
  }, []);

  // Stay in sync with live CSS var updates (e.g. settings page live preview).
  // The value goes through the same resolver AppShell used, so a preview can
  // only show what a reload would.
  useEffect(() => {
    if (demoMode) return;
    const readVar = () => {
      const val = getComputedStyle(document.documentElement).getPropertyValue("--brand-dark").trim();
      if (val) setSidebarBg(resolveSidebarBg(val, isMultiTenant));
    };
    readVar();
    const observer = new MutationObserver(readVar);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, [demoMode, isMultiTenant]);

  // Shared via @/lib/nav-theme so callers cannot drift.
  const palette = navPalette(sidebarBg);
  const { isDark, fg, fgActive, activeBg, activeBoxShadow, dividerColor, hoverBg } = palette;
  const footerTrackBg = isDark ? "rgba(255,255,255,0.14)" : "var(--surface-container-highest, #e0e3e5)";
  const { isOpen, close } = useMobileNav();
  const { openPanel: openHelp, open: helpOpen, closePanel: closeHelp } = useHelp();
  const {
    openPanel: openCommandPanel,
    open: commandPanelOpen,
    closePanel: closeCommandPanel,
  } = useCommandPanel();
  const { open: settingsOpen, openSettings } = useSettingsModal();
  // "Do It For Me" is a per-user beta, so the rail asks the server rather
  // than deriving it from the plan: the district toggle and the tester
  // allowlist are both folded into this one answer by tools-config.
  const [commandBarEnabled, setCommandBarEnabled] = useState(false);
  // /archive folds in here too for a PUBLIC visitor — see isPublicArchiveRoute.
  const chromeless = isChromelessRoute(pathname) || isPublicArchiveRoute(pathname, role);
  const router = useRouter();
  const [activeMeetingId, setActiveMeetingId] = useState<string | null>(null);
  const [activeMeetingDate, setActiveMeetingDate] = useState<string | null>(null);
  const [sidebarFeed, setSidebarFeed] = useState<{
    upcoming: Array<{ id: string; title: string; date: string }>;
    archived: Array<{ id: string; title: string; date: string }>;
  }>({ upcoming: [], archived: [] });
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set(["/dashboard"]));

  const toggleSection = (href: string) =>
    setExpandedSections((prev) => {
      const next = new Set(prev);
      if (next.has(href)) next.delete(href); else next.add(href);
      return next;
    });

  // Auto-expand the section containing the active meeting
  useEffect(() => {
    if (!activeMeetingDate) return;
    const todayStr = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Chicago",
      year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date());
    const section = activeMeetingDate >= todayStr ? "/dashboard" : "/archive";
    setExpandedSections((prev) => {
      if (prev.has(section)) return prev;
      const next = new Set(prev);
      next.add(section);
      return next;
    });
  }, [activeMeetingDate]);

  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  // Platform routes live outside every tenant — a platform admin is not scoped
  // to one, and /platform is a RESERVED_PATH the proxy never treats as a slug.
  // Prefixing them would produce /{slug}/platform/..., which does not exist.
  const prefixHref = (href: string) =>
    href === "/platform" || href.startsWith("/platform/") ? href : `${prefix}${href}`;
  const warmEdit = useAgendaEditWarmup(prefix);

  // Close drawer on route change
  useEffect(() => {
    close();
  }, [pathname, close]);

  // Close on Escape key
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && isOpen) close();
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, close]);

  // Lock body scroll when drawer is open
  useEffect(() => {
    if (isOpen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  // Track active meeting date for edit/item pages
  useEffect(() => {
    const match = pathname.match(EDIT_CONTEXT_RE);
    if (!match) {
      setActiveMeetingId(null);
      setActiveMeetingDate(null);
      return;
    }
    const id = match[1];
    if (id === activeMeetingId) return;
    setActiveMeetingId(id);
    // Already told, by the /edit-data payload this navigation was warmed with.
    // The common path into both editors is a warm one, so this is usually the
    // answer and no request happens at all.
    const known = knownMeetingDate(id);
    if (known) {
      setActiveMeetingDate(known);
      return;
    }
    // Clear the previous meeting's date so the sub-item doesn't briefly
    // render in the wrong bucket (upcoming vs archived) while the new
    // meeting's date is being fetched.
    setActiveMeetingDate(null);
    // Only the date is needed here (bucketing the active meeting into the
    // upcoming/archive section) — request the lightweight field instead of the
    // full meeting graph (~48 KB → ~30 B).
    fetch(`${prefix}/api/meetings/${id}?fields=date`)
      .then((r) => r.ok ? r.json() : null)
      .then((json) => { if (json?.data?.date) setActiveMeetingDate(json.data.date); })
      .catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname, prefix]);

  // Sidebar quick-links: 2 soonest upcoming + 2 most-recent published.
  // Refetched on pathname change so the lists stay fresh as the user navigates
  // (creating or publishing a meeting then nav'ing elsewhere refreshes the feed).
  // Hidden for board members and board presidents — they don't manage the schedule
  // and don't need the date shortcuts cluttering their nav.
  const hideSidebarFeed = role === "BOARD_MEMBER" || role === "BOARD_PRESIDENT";
  // Mirrors EDITOR_ROLES in the agenda editor: warming /edit-data for anyone
  // else just buys a 403.
  const canEditAgendas =
    role === "PLATFORM_ADMIN" || role === "SUPERUSER" || role === "ADMIN" || role === "STAFF";
  const isMeetingViewerPage = /\/meetings\/[^/]+\/?$/.test(pathname);
  useEffect(() => {
    // Platform admin (and unslugged routes) have no tenant DB — skip rather
    // than hit /api/meetings/sidebar and 500 on "No tenant context".
    if (hideSidebarFeed || isMeetingViewerPage || !tenantSlug) return;
    if (pathname.startsWith("/platform")) return;
    // Demo: paint the seeded meetings as shortcuts without a network round
    // trip (there is no /demo/api/meetings/sidebar handler).
    if (demoMode) {
      const todayStr = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Chicago",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      }).format(new Date());
      // Loaded on demand: the demo store and its seed would otherwise ride in
      // every page's bundle for the one route that uses them.
      let cancelledDemo = false;
      void import("@/lib/demo/store").then(({ getDemoState }) => {
        if (cancelledDemo) return;
        const meetings = getDemoState().meetings;
        const data: SidebarFeedData = {
          upcoming: meetings
            .filter((m) => m.date >= todayStr)
            .sort((a, b) => compareMeetingsChronologically(a, b))
            .slice(0, 3)
            .map((m) => ({ id: m.id, title: m.title, date: m.date })),
          archived: meetings
            .filter((m) => m.status === "PUBLISHED")
            .sort((a, b) => compareMeetingsChronologically(a, b, "desc"))
            .slice(0, 3)
            .map((m) => ({ id: m.id, title: m.title, date: m.date })),
        };
        for (const m of [...data.upcoming, ...data.archived]) {
          rememberMeetingDate(m.id, m.date);
        }
        setSidebarFeed(data);
      });
      return () => {
        cancelledDemo = true;
      };
    }
    // Reuse a fresh cached feed instead of refetching on every navigation —
    // unless a tenant-data write happened since it was fetched (creating or
    // publishing a meeting), in which case it's stale regardless of TTL.
    const cached = sidebarFeedCache.get(prefix);
    if (
      cached &&
      Date.now() - cached.fetchedAt < SIDEBAR_FEED_TTL_MS &&
      getLastTenantDataMutationAt() < cached.fetchedAt
    ) {
      setSidebarFeed(cached.data);
      return;
    }
    let cancelled = false;
    fetch(`${prefix}/api/meetings/sidebar`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        const data: SidebarFeedData = {
          upcoming: Array.isArray(json.upcoming) ? json.upcoming : [],
          archived: Array.isArray(json.archived) ? json.archived : [],
        };
        sidebarFeedCache.set(prefix, { data, fetchedAt: Date.now() });
        // Every shortcut in this feed carries its meeting's date, which is the
        // one field the active-meeting effect above would otherwise go and ask
        // for after the click. Record them now and that request never happens.
        for (const m of [...data.upcoming, ...data.archived]) {
          rememberMeetingDate(m.id, m.date);
        }
        setSidebarFeed(data);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [pathname, prefix, hideSidebarFeed, isMeetingViewerPage, tenantSlug, demoMode]);

  useEffect(() => {
    // Same skip conditions as the sidebar feed: no tenant, no capability.
    if (!tenantSlug || pathname.startsWith("/platform") || demoMode) return;
    // The route is behind requireAuth(). NavBar mounts on every page, the
    // public agenda viewer and landing page included (this effect runs even
    // where the component returns null), so without this every anonymous
    // page view cost a 401 — #898.
    if (!user) return;
    // No TTL — the flag is effectively session-constant, so once fetched for
    // this prefix it's reused for the rest of the session.
    const cached = configPublicCache.get(prefix);
    if (cached) {
      setCommandBarEnabled(cached.commandBarEnabled);
      setMcpConnectorEnabled(cached.mcpConnectorEnabled);
      setFeatureRequestCallEnabled(cached.featureRequestCallEnabled);
      return;
    }
    let cancelled = false;
    // Through the shared reader rather than a bare fetch: the dashboard and
    // every upload component read the same payload on the same tick, and the
    // reader collapses those into one in-flight request. The module cache
    // above still governs THIS flag — it has no TTL, so the nav never refetches
    // even once the reader's own 30s window has passed.
    getPublicConfig(prefix)
      .then((json) => {
        if (cancelled || !json) return;
        const commandBarEnabled = json.commandBarEnabled === true;
        const mcpEnabled = json.mcpConnectorEnabled === true;
        const featureRequestEnabled = json.featureRequestCallEnabled === true;
        configPublicCache.set(prefix, {
          commandBarEnabled,
          mcpConnectorEnabled: mcpEnabled,
          featureRequestCallEnabled: featureRequestEnabled,
        });
        setCommandBarEnabled(commandBarEnabled);
        setMcpConnectorEnabled(mcpEnabled);
        setFeatureRequestCallEnabled(featureRequestEnabled);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [prefix, pathname, tenantSlug, demoMode, user]);

  // Idle warm-up for the sidebar's meeting-date shortcuts.
  //
  // The dashboard warms its most likely Edit target as soon as it settles.
  // The sidebar did not, so going from one agenda straight to another date was
  // always a cold navigation unless the user happened to dwell on the link long
  // enough for the hover prefetch to land — which is why the two entry points
  // felt different, and why touch (no hover event exists) never got the fast
  // path at all. Warm the top upcoming shortcut that isn't already open: the
  // single likeliest next click, and one payload rather than the whole feed.
  useEffect(() => {
    if (hideSidebarFeed || !canEditAgendas) return;
    const candidate = sidebarFeed.upcoming.find((m) => m.id !== activeMeetingId);
    if (!candidate) return;
    const warm = () => warmEdit(candidate.id);
    // requestIdleCallback keeps this off the critical path of whatever page the
    // nav is mounted on; the timeout is the Safari fallback.
    const idle = window.requestIdleCallback?.(warm);
    const timer = idle === undefined ? window.setTimeout(warm, 1500) : null;
    return () => {
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [hideSidebarFeed, canEditAgendas, sidebarFeed.upcoming, activeMeetingId, warmEdit]);

  // A left-docked panel with collapseNav (e.g. AI quality review) collapses the
  // nav to an icon rail. panelWidth is the widest open docked panel.
  // pinnedRail is the user's sidebar minimizer — same icon rail, on demand.
  const { railMode, panelWidth, docked, pinnedRail, setPinnedRail, sideRail, railPanelOpen } = useLeftDock();

  /**
   * Whether the sidebar should render its full (labeled) layout right now.
   * Mirrors `!railMode`, except collapsing lags behind it by one beat: the
   * `<aside>` width starts animating toward the rail width immediately, but
   * labels stay mounted for a moment so the bar visibly starts narrowing
   * before text disappears, instead of text vanishing in the same frame the
   * collapse begins. Expanding back out is immediate — nothing to sequence
   * there, and a delay on that side is what caused subitems to reappear late
   * and shove icons down.
   */
  const [showFull, setShowFull] = useState(!railMode);
  useEffect(() => {
    if (!railMode) {
      setShowFull(true);
      return;
    }
    // Do not clear expandedSections here: collapsing open meeting-date trees
    // animates their height away and shoves every icon below them upward
    // during the width transition. `showFull` already hides CollapsibleContent
    // in rail mode, so the trees simply are not shown.
    const timer = setTimeout(() => setShowFull(false), 150);
    return () => clearTimeout(timer);
  }, [railMode]);

  /**
   * In the rail, the Archive date stack is what gives up room first.
   *
   * Dashboard's upcoming dates are deliberately left alone — those are the
   * meetings being worked on — and the full sidebar is left alone too: it
   * scrolls with its labels intact, and folding a section there would hide
   * something the user opened by hand. `railDatesStayFolded` holds the rule
   * itself, including why it cannot simply re-ask "is it overflowing?".
   */
  const navScrollRef = useRef<HTMLElement | null>(null);
  const railDatesRef = useRef<HTMLDivElement | null>(null);
  const railDatesHeightRef = useRef(0);
  const [railDatesCrowded, setRailDatesCrowded] = useState(false);

  useEffect(() => {
    if (showFull) {
      setRailDatesCrowded(false);
      return;
    }
    const el = navScrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;

    const measure = () => {
      // Only readable while the stack is mounted — keep the last height so the
      // unfold test still has a number to compare against once it is folded.
      if (railDatesRef.current) {
        railDatesHeightRef.current = railDatesRef.current.offsetHeight;
      }
      setRailDatesCrowded((folded) =>
        railDatesStayFolded(folded, {
          clientHeight: el.clientHeight,
          scrollHeight: el.scrollHeight,
          datesHeight: railDatesHeightRef.current,
        })
      );
    };

    // First pass after layout, not during the effect — the rail's width
    // transition is still running when this mounts.
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    // The scroll box is flex-1, so its own size only changes with the window.
    // Watch the rows too: the meeting feed arriving is a content change.
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [showFull, sidebarFeed, expandedSections]);

  // What the page, rather than the person, decides about the width: a route
  // without chrome, or one that draws the side-panel rail. null until the
  // first run, which is a page arriving too.
  const routeLayoutRef = useRef<string | null>(null);

  // --sidebar-width clears primary + docked panel from main content.
  //
  // A layout effect so the width is right in the frame the page first paints
  // in. #main-content eases its margin over 0.3s, which is right for the
  // person's own changes (pinning the rail, opening a docked panel) and wrong
  // for a page arriving: going into an editor (side rail) or out of the
  // immersive viewer (no chrome) slid the whole page sideways after it had
  // already appeared. Those changes are applied with the transition held off.
  useLayoutEffect(() => {
    if (typeof window === "undefined" || window.innerWidth < 768) return;
    const applySidebarWidth = () => {
      // Runs even on the routes that return null below — hooks always do — so
      // this has to say "no sidebar" explicitly. Left to fall through, it would
      // set a width for a sidebar that never renders and #main-content would sit
      // indented against empty space.
      if (chromeless) {
        document.documentElement.style.setProperty("--sidebar-width", "0px");
        document.documentElement.style.removeProperty("--side-rail-balance");
        document.documentElement.style.removeProperty("--panel-dock-left");
        return;
      }
      // The side-panel rail (drawn below, when a page asks for one) sits beside
      // the nav as its own tile: the page clears it, and its drawers join onto
      // its right edge.
      const primaryWidth =
        (railMode ? NAV_RAIL_WIDTH : PRIMARY_WIDTH) +
        (sideRail ? EDGE_TAB_RAIL_GUTTER + EDGE_TAB_RAIL_WIDTH : 0);
      const width = primaryWidth + panelWidth;
      document.documentElement.style.setProperty("--sidebar-width", `${width}px`);
      // The rail's width again, as right padding on #main-content (globals.css),
      // so pages with and without the rail centre their column on one axis.
      if (sideRail) {
        document.documentElement.style.setProperty(
          "--side-rail-balance",
          `${EDGE_TAB_RAIL_GUTTER + EDGE_TAB_RAIL_WIDTH}px`,
        );
      } else {
        document.documentElement.style.removeProperty("--side-rail-balance");
      }
      // Published for any open panel, pushing or overlay — it is where a panel
      // starts, not how much room it takes.
      if (docked || sideRail) {
        document.documentElement.style.setProperty("--panel-dock-left", `${primaryWidth}px`);
      } else {
        document.documentElement.style.removeProperty("--panel-dock-left");
      }
    };
    const routeLayout = `${chromeless}:${sideRail}`;
    const routeChanged = routeLayoutRef.current !== routeLayout;
    routeLayoutRef.current = routeLayout;
    const main = routeChanged ? document.getElementById("main-content") : null;
    if (main) main.dataset.routeTransitionLock = "true";
    try {
      applySidebarWidth();
    } finally {
      if (main) {
        // Resolve the new margin while the lock still holds, so lifting it is
        // not itself a style change the transition could pick up.
        void getComputedStyle(main).marginLeft;
        delete main.dataset.routeTransitionLock;
      }
    }
  }, [railMode, panelWidth, docked, chromeless, sideRail]);

  // The side-panel rail's colours, for the drawers that join it: each one is
  // a white sheet inside a frame of this gray, the way the open button is
  // white on the rail (agenda-quick-nav, minutes-drawers, quality-review-panel).
  useEffect(() => {
    const root = document.documentElement.style;
    root.setProperty("--side-rail-bg", sidebarBg);
  }, [sidebarBg]);

  // Platform admin has its own isolated layout
  if (pathname.startsWith("/platform")) return null;
  // Signup and friends: no district yet, so nothing for a sidebar to link to.
  if (chromeless) return null;
  // Standalone print/share views — render the page content only, no chrome.
  if (/\/quality-review(\/|$)/.test(pathname)) return null;
  // The immersive agenda viewer draws its own sidebar and covers the whole
  // viewport, so this one was already invisible there — rendered, painted
  // over, and costing a paint for nothing. Hooks above still run, exactly as
  // on the other early returns here.
  if (isMeetingViewerPage) return null;

  const isActive = (item: (typeof navItems)[number]) => {
    if ("adminPattern" in item && item.adminPattern) {
      // Settings opens a modal now — highlight while it's open, or while still
      // on a legacy /admin deep link before the modal mount redirects away.
      if (item.href === "/admin/settings/meeting") {
        return (
          settingsOpen ||
          pathname.startsWith(prefixHref(item.adminPattern)) ||
          pathname.startsWith(item.adminPattern)
        );
      }
      return (
        pathname.startsWith(prefixHref(item.adminPattern)) ||
        pathname.startsWith(item.adminPattern)
      );
    }
    const href = prefixHref(item.href);
    if (pathname === href || pathname.startsWith(href + "/")) return true;
    // Also match bare path — middleware rewrites strip the slug prefix, so
    // usePathname() returns "/dashboard" even when the browser shows "/{slug}/dashboard".
    if (pathname === item.href || pathname.startsWith(item.href + "/")) return true;

    // Meeting sub-pages: working on a meeting (edit/items/tools, minutes
    // editor) → Dashboard, which the meeting's own date sub-item then takes
    // the highlight from; reading a published one → Archive.
    const onMeetingPage =
      pathname.startsWith(prefixHref("/meetings/")) ||
      pathname.startsWith("/meetings/");
    if (onMeetingPage) {
      const isEditPage = EDIT_CONTEXT_RE.test(pathname);
      if (item.href === "/dashboard" && isEditPage) return true;
      if (item.href === "/archive" && !isEditPage) return true;
    }

    return false;
  };

  return (
    <>
      {/* Backdrop overlay — mobile only */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={close}
          aria-hidden="true"
        />
      )}

      {/* Primary sidebar. */}
      <aside
        className={`fixed top-[calc(3.5rem+var(--banner-offset,0px))] md:top-[var(--banner-offset,0px)] left-0 h-[calc(100vh-3.5rem-var(--banner-offset,0px))] md:h-[calc(100vh-var(--banner-offset,0px))] flex flex-col z-40 transition-[transform,width] duration-300 ease-in-out ${
          isOpen ? "translate-x-0" : "max-md:-translate-x-full"
        }`}
        style={{
          width: `${railMode ? NAV_RAIL_WIDTH : PRIMARY_WIDTH}px`,
          background: sidebarBg,
          "--nav-fg": fg,
          "--nav-fg-active": fgActive,
          "--nav-active-bg": activeBg,
          "--nav-hover-bg": hoverBg,
          "--nav-divider": dividerColor,
        } as CSSProperties}
        role="banner"
      >
        {/* Collapse / expand, sitting on the sidebar's right edge level with the
            wordmark — half over the sidebar, half over the page. Desktop only:
            below md the sidebar is an overlay drawer with its own close. */}
        <CollapseChevronButton
          direction={showFull ? "left" : "right"}
          label={showFull ? "Collapse sidebar" : "Expand sidebar"}
          pressed={pinnedRail}
          onClick={() => setPinnedRail(showFull)}
          className="absolute -right-3 top-[24px] z-50 hidden md:inline-flex"
        />

        {/* Product brand + district — hidden on mobile.
            Full and rail share an identical two-row stack (fixed row heights +
            the same gap), so collapsing only swaps labels for icons — the nav
            below does not move. */}
        <div
          className={cn(
            "hidden md:block pt-5 pb-4 overflow-hidden",
            showFull && "px-3",
          )}
        >
          <div className="min-w-0 space-y-3">
            <div
              className={cn(
                "flex h-8 shrink-0 items-center overflow-hidden",
                showFull ? "gap-1.5 px-3" : "justify-center",
              )}
              style={{ color: showFull ? fg : fgActive }}
              title={showFull ? undefined : "BoardDrive"}
            >
              {/* The flat papers-folder wordmark (icon + BOARDDRIVE in caps, lettering
                  centred on the icon) when the labels show; the
                  folder alone on the rail. Both are navy-on-transparent art,
                  so they read on the light sidebar every multi-tenant district
                  gets — a legacy dark single-tenant brand colour is the one
                  place they would sink. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={showFull ? "/boarddrive-wordmark-one-line.svg" : "/boarddrive-logo.svg"}
                alt="BoardDrive"
                className={cn("w-auto shrink-0 object-contain", showFull ? "h-[26px]" : "h-7")}
              />
            </div>
            {districtName && (
              <div
                className={cn(
                  "flex h-8 shrink-0 items-center overflow-hidden",
                  showFull ? "px-3" : "justify-center",
                )}
              >
                {showFull ? (
                  <span
                    // `truncate` brings overflow:hidden, so the line box is
                    // also the clip box — leading-none made it exactly the font
                    // size and cut the descenders off ("Warren Township Hig…"
                    // lost the tail of its g). The row is h-8, so 1.5 fits.
                    className="block truncate leading-normal"
                    style={{ fontSize: "1rem", fontWeight: 600, color: fg }}
                  >
                    {districtName}
                  </span>
                ) : brandLogo ? (
                  // Rail: park the district mark up here in place of the
                  // initial letter so the footer stays icon-sized chrome only.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={brandLogo}
                    alt=""
                    title={districtName}
                    className="rounded-lg object-contain"
                    style={{
                      height: 28,
                      width: 28,
                      background: "rgba(255,255,255,0.08)",
                    }}
                  />
                ) : (
                  <Avatar className="size-7" title={districtName}>
                    <AvatarFallback
                      style={{
                        background: isDark ? "rgba(255,255,255,0.15)" : "var(--primary-100)",
                        color: isDark ? "white" : "var(--primary-700)",
                        fontSize: "0.75rem",
                        fontWeight: 600,
                      }}
                    >
                      {districtName.trim().charAt(0).toUpperCase()}
                    </AvatarFallback>
                  </Avatar>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Navigation links — same inter-item gap in both modes so icons do
            not creep when the rail toggles. */}
        <nav
          ref={navScrollRef}
          className={cn(
            "flex-1 space-y-0.5 overflow-y-auto",
            showFull && "px-3",
          )}
          aria-label="Main navigation"
          data-tour="nav-sidebar"
        >
          {navItems.map((item) => {
            if (item.requiresAuth && !user) return null;
            if (item.adminOnly && role !== "SUPERUSER" && role !== "PLATFORM_ADMIN") return null;
            if ("proOnly" in item && item.proOnly && !isProEnabled) return null;
            if ("libraryOnly" in item && item.libraryOnly && !isLibraryEnabled) return null;
            if (role === "PLATFORM_ADMIN" && !tenantSlug && !item.adminOnly) return null;
            // READER only sees the published archive — no dashboard, no admin.
            if (role === "READER" && item.href !== "/archive") return null;

            // Build the sub-list for this nav link: up to 2 entries from the
            // feed, plus the active meeting if it belongs in this bucket and
            // isn't already shown.
            const todayStr = new Intl.DateTimeFormat("en-CA", {
              timeZone: "America/Chicago",
              year: "numeric",
              month: "2-digit",
              day: "2-digit",
            }).format(new Date());
            const isActiveUpcoming = activeMeetingDate ? activeMeetingDate >= todayStr : null;
            let subItems: Array<{ id: string; title: string; date: string }> = [];
            if (hideSidebarFeed) {
              // Board members / presidents don't see the date shortcuts.
            } else if (item.href === "/dashboard") {
              subItems = sidebarFeed.upcoming.slice(0, 3);
              if (
                activeMeetingId &&
                activeMeetingDate &&
                isActiveUpcoming === true &&
                !subItems.some((m) => m.id === activeMeetingId)
              ) {
                subItems = [...subItems, { id: activeMeetingId, title: "", date: activeMeetingDate }];
              }
            } else if (item.href === "/archive") {
              subItems = sidebarFeed.archived.slice(0, 3);
              if (
                activeMeetingId &&
                activeMeetingDate &&
                isActiveUpcoming === false &&
                !subItems.some((m) => m.id === activeMeetingId)
              ) {
                subItems = [...subItems, { id: activeMeetingId, title: "", date: activeMeetingDate }];
              }
            }

            const rawActive = isActive(item);
            // Suppress the parent's "active" highlight when:
            //   (a) a sub-item is the actual active meeting — the sub-item carries the highlight, OR
            //   (b) we're inside an agenda editor and this is the Dashboard nav (the sidebar
            //       still maps edit pages to Dashboard via isActive(), but visually the user
            //       is in the meeting, not on the Dashboard page).
            const subItemIsActive = subItems.some((m) => m.id === activeMeetingId);
            const suppressEditorParent = !!activeMeetingId && item.href === "/dashboard";
            const active = rawActive && !subItemIsActive && !suppressEditorParent;
            const href = prefixHref(item.href);

            const isExpanded = expandedSections.has(item.href);
            const treeColor = isDark ? "rgba(255,255,255,0.14)" : "rgba(0,32,69,0.12)";

            const isSettings = item.href === "/admin/settings/meeting";
            // Fixed h-12 in both modes: expanded rows grow with the label's
            // line-box (py-3 + ~1.5lh), icon-only rows stay shorter, and the
            // difference stacked across every link is the upward jump on
            // collapse. Locking height keeps icon centres put.
            const navRowClass = cn(
              "flex h-12 flex-1 items-center",
              !showFull ? "justify-center" : "gap-3 px-3 text-left",
            );
            const navLinkInner = (
              <>
                <span style={{ color: active ? fgActive : fg }}>{item.icon}</span>
                {showFull && (
                  <span className={cn("leading-none whitespace-nowrap", active ? "font-medium" : "font-normal")}>
                    {item.label}
                  </span>
                )}
              </>
            );
            const navLink = demoMode ? (
              <InertNavTarget
                className={navRowClass}
                style={{ fontSize: "1rem", color: active ? fgActive : fg }}
                feature={demoFeatureForPath(item.href)}
              >
                {navLinkInner}
              </InertNavTarget>
            ) : isSettings ? (
              <button
                type="button"
                className={navRowClass}
                style={{ fontSize: "1rem", color: active ? fgActive : fg, background: "transparent", border: "none", cursor: "pointer" }}
                // The modal and its first panel are lazy chunks, and the panel
                // fetches its settings on mount. Start all three on the hover
                // (or focus, or the touch/press that precedes a click) so the
                // open lands on a seeded form instead of a loader. pointerdown
                // covers a direct click with no prior hover.
                onMouseEnter={() => warmSettingsModal(tenantSlug)}
                onFocus={() => warmSettingsModal(tenantSlug)}
                onTouchStart={() => warmSettingsModal(tenantSlug)}
                onPointerDown={() => warmSettingsModal(tenantSlug)}
                onClick={() => {
                  warmSettingsModal(tenantSlug);
                  close();
                  openSettings("meeting");
                }}
              >
                {navLinkInner}
              </button>
            ) : (
              <Link
                href={href}
                // Don't prefetch heavy/cold routes from the dashboard. Archive
                // still server-renders its full meeting list — a full prefetch
                // of it is ~42 KB for a page the user may never visit. Only
                // Dashboard prefetches (cheap RSC) and warms its data.
                // The Library is the same story: a rarely-opened page that
                // every page view was prefetching. It warms on hover/focus
                // instead, so the click is still fast for someone headed there.
                prefetch={item.href === "/archive" || item.href === "/policies" ? false : undefined}
                // Same reason, for <ReturnWarmup />'s re-prefetch on return.
                data-return-warm={item.href === "/archive" ? "off" : undefined}
                className={navRowClass}
                style={{ fontSize: "1rem", color: active ? fgActive : fg }}
                onMouseEnter={() => { if (item.href === "/dashboard" || item.href === "/policies") router.prefetch(href); }}
                onFocus={() => { if (item.href === "/dashboard" || item.href === "/policies") router.prefetch(href); }}
              >
                {navLinkInner}
              </Link>
            );

            return (
              <Collapsible
                key={item.href}
                asChild
                // Open only once there is something to show. The content below
                // is mounted from the start, closed, so when the meeting feed
                // arrives the list opens with the same motion as a click.
                // Mounted already open (as it was when it only rendered once
                // the feed had arrived), Radix skips the mount animation and
                // the dates popped in.
                open={isExpanded && subItems.length > 0}
                onOpenChange={() => toggleSection(item.href)}
              >
                <div>
                  <div
                    data-nav-row
                    className={cn(
                      "flex items-center rounded-lg transition-colors relative",
                      // Rail: inset so the hover/selected box is a 48px square
                      // centred in the 64px rail, not a band edge to edge.
                      !showFull && "mx-2",
                      // In the demo the label navigates nowhere, so a hover
                      // tint across the whole row promises a click that never
                      // lands. Kept only where the expand chevron beside it
                      // still opens the meeting list.
                      (!demoMode || (showFull && subItems.length > 0)) &&
                        "hover:bg-[var(--nav-hover-bg)]",
                    )}
                    style={{
                      background: active ? activeBg : undefined,
                      boxShadow: active ? activeBoxShadow : undefined,
                    }}
                  >
                    <RailLabel show={!showFull} label={item.label}>{navLink}</RailLabel>
                    {showFull && subItems.length > 0 && (
                      <CollapsibleTrigger asChild>
                        <button
                          className="flex h-12 shrink-0 items-center pr-2.5 pl-1 transition-colors"
                          style={{ color: active ? fgActive : fg }}
                          aria-label={isExpanded ? "Collapse" : "Expand"}
                        >
                          <ChevronDown
                            className="w-3.5 h-3.5 transition-transform duration-200"
                            style={{ transform: isExpanded ? "rotate(0deg)" : "rotate(-90deg)" }}
                          />
                        </button>
                      </CollapsibleTrigger>
                    )}
                  </div>
                  {/* Rail mode: the meeting shortcuts are the one thing in the
                      rail that is data rather than a destination, so they are
                      set as data — a tracked-out month label over a tabular
                      day, closed by a rule below that marks the change of
                      register — rather than squeezed into the shape of an
                      icon. As "9/24" at the icons' own size they read as a
                      glyph that failed to load; two registers, deliberately
                      different, read as hierarchy.

                      Shown only for a section that was already expanded —
                      collapsing to the rail must not itself open a section
                      (Archive included) that the user never asked to see. Kept
                      as a plain conditional — not Collapsible — because there's
                      no chevron to drive it in rail mode, and using Collapsible
                      here would replay the mount/collapse animation on every
                      rail toggle.

                      Archive's stack also folds when the rail runs out of
                      vertical room — see railDatesCrowded. */}
                  {!showFull && isExpanded && subItems.length > 0 &&
                    !(item.href === "/archive" && railDatesCrowded) && (
                    // Same height as the expanded tree for any number of dates
                    // (mt-1 + one 2.25rem row per date + mb-1.5), so the icons
                    // below stay put when the rail toggles: each date gets a
                    // 2.25rem slot (an expanded row is py-1.5 + a 1.5rem line)
                    // with no gap between.
                    <div
                      ref={item.href === "/archive" ? railDatesRef : undefined}
                      className="relative flex flex-col items-center pt-1 pb-1.5"
                    >
                      {subItems.map((m) => {
                        const isActiveItem = m.id === activeMeetingId;
                        const d = new Date(m.date + "T00:00:00");
                        const stackStyle = {
                          color: isActiveItem ? fgActive : fg,
                          padding: "0 6px",
                          background: isActiveItem ? activeBg : undefined,
                          boxShadow: isActiveItem ? activeBoxShadow : undefined,
                        } as const;
                        const stackClass = cn(
                          "flex h-9 flex-col items-center justify-center gap-px rounded-md transition-colors",
                          "hover:bg-[var(--nav-hover-bg)]",
                        );
                        const stackTitle = d.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
                        const stackBody = (
                          <>
                            <span
                              // The body face, like the expanded sidebar's
                              // dates. Uppercase and tracked out is what
                              // carries "label" here.
                              style={{
                                fontSize: "0.5625rem",
                                fontWeight: 600,
                                letterSpacing: "0.1em",
                                lineHeight: 1,
                                opacity: 0.75,
                              }}
                            >
                              {d.toLocaleDateString("en-US", { month: "short" }).toUpperCase()}
                            </span>
                            <span
                              // Set exactly like the expanded sidebar's date
                              // rows (body face, 1rem, regular weight, normal
                              // spacing and figures), so collapsing changes the
                              // layout, not the type — including bold for the
                              // meeting whose page you are on.
                              style={{
                                fontSize: "1rem",
                                fontWeight: isActiveItem ? 600 : 400,
                                lineHeight: 1,
                              }}
                            >
                              {d.getDate()}
                            </span>
                          </>
                        );
                        // The demo's seeded meetings are real demo pages, so
                        // these stay links there too — only the server-backed
                        // warmup is skipped.
                        return (
                          <Link
                            key={m.id}
                            href={prefixHref(`/meetings/${m.id}/edit`)}
                            {...(demoMode ? {} : agendaEditWarmupProps(warmEdit, m.id))}
                            className={stackClass}
                            title={stackTitle}
                            aria-label={stackTitle}
                            style={stackStyle}
                          >
                            {stackBody}
                          </Link>
                        );
                      })}
                    </div>
                  )}
                  {showFull && (
                    <CollapsibleContent>
                      <div
                        className="ml-5 mt-1 mb-1.5"
                        style={{ borderLeft: `1.5px solid ${treeColor}` }}
                      >
                        {subItems.map((m, idx) => {
                          const isActiveItem = m.id === activeMeetingId;
                          const isTopItem = idx === 0;
                          const topLabel = item.href === "/dashboard" ? "next" : "latest";
                          const rowStyle = {
                            fontSize: "1rem",
                            color: isActiveItem ? fgActive : fg,
                            // Bold when you are on this meeting's page.
                            fontWeight: isActiveItem ? 600 : 400,
                            paddingLeft: "14px",
                            paddingRight: "8px",
                            background: isActiveItem ? activeBg : undefined,
                            boxShadow: isActiveItem ? activeBoxShadow : undefined,
                          } as const;
                          const rowClass = cn(
                            "flex items-center py-1.5 transition-colors rounded-r-md relative",
                            "hover:bg-[var(--nav-hover-bg)]",
                          );
                          const rowBody = (
                            <>
                              {/* Horizontal tree connector */}
                              <span
                                className="absolute"
                                style={{
                                  left: 0,
                                  top: "50%",
                                  width: "9px",
                                  height: "1.5px",
                                  background: treeColor,
                                  transform: "translateY(-50%)",
                                }}
                              />
                              {/* items-baseline: the "← next" label is
                                  0.8125rem against the date's 1rem, and two
                                  runs of text set beside each other read as
                                  aligned when they share a baseline, not a
                                  centre. items-center lifts the smaller one
                                  ~1px and it reads as floating.

                                  What actually looked misaligned before was the
                                  "←" character sitting low in its own line box,
                                  not this — see the icon below. */}
                              <span className="flex items-baseline gap-1.5 w-full px-1.5 whitespace-nowrap">
                                {new Date(m.date + "T00:00:00").toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
                                {isTopItem && (
                                  <span
                                    className="inline-flex items-center gap-1 font-normal"
                                    style={{ fontSize: "0.8125rem", opacity: 0.6 }}
                                  >
                                    {/* A real icon rather than a "←" character:
                                        the glyph's own metrics sat it well below
                                        the middle of the label, and a text arrow
                                        gives nothing to correct that with. 12px
                                        at stroke 2 matches the label's weight;
                                        14px looked better alone but pushed this
                                        span's baseline 1px off the date's. */}
                                    <ArrowLeft
                                      className="size-3"
                                      strokeWidth={2}
                                      aria-hidden="true"
                                    />
                                    {/* Wrapped, not a bare text node: an
                                        anonymous flex item contributes no
                                        baseline to this inline-flex box, which
                                        drops the whole label 1.5px below the
                                        date it sits beside. */}
                                    <span>{topLabel}</span>
                                  </span>
                                )}
                              </span>
                            </>
                          );
                          return (
                            <Link
                              key={m.id}
                              href={prefixHref(`/meetings/${m.id}/edit`)}
                              className={rowClass}
                              {...(demoMode ? {} : agendaEditWarmupProps(warmEdit, m.id))}
                              style={rowStyle}
                            >
                              {rowBody}
                            </Link>
                          );
                        })}
                      </div>
                    </CollapsibleContent>
                  )}
                </div>
              </Collapsible>
            );
          })}

          {/* Do It For Me — type an instruction, get a filled-in form to confirm.
              Beta, so it is absent unless the district switched it on and this
              user is on the tester list (when there is one). */}
          {user && commandBarEnabled && role !== "PLATFORM_ADMIN" && role !== "READER" && (
            <PanelRailButton
              palette={palette}
              railMode={!showFull}
              open={commandPanelOpen}
              label="Do It For Me"
              tourTarget="nav-command-panel"
              icon={<Wand2 className="nav-icon nav-icon-command size-5" strokeWidth={1.75} />}
              inert={demoMode}
              onClick={() => {
                if (demoMode) return showDemoNotice({ kind: "elsewhere", feature: "Do It For Me" });
                close();
                closeHelp();
                openCommandPanel();
              }}
            />
          )}

          {/* Help — opens the slide-out panel: searchable guides, "Show me" to
              run the tour on the exact control, and Tour this page. One entry
              rather than the Help/Tour pair it replaces. */}
          {user && role !== "PLATFORM_ADMIN" && role !== "READER" && (
            <PanelRailButton
              palette={palette}
              railMode={!showFull}
              open={helpOpen}
              label="Help"
              tourTarget="nav-help-tour"
              icon={<HelpCircle className="nav-icon nav-icon-help size-5" strokeWidth={1.75} />}
              inert={demoMode}
              onClick={() => {
                if (demoMode) return showDemoNotice({ kind: "elsewhere", feature: "Help" });
                close();
                closeCommandPanel();
                openHelp();
              }}
            />
          )}

        </nav>

        {/* District brand logo — expanded sidebar only. In the rail it lives
            in the header (replacing the district initial) so the footer stays
            a tight column of icon chrome. Slot height is fixed so the footer
            below does not jump when the image scales; height/margin in px so
            the gap above the footer rule stays put when reader font-size
            changes. */}
        {brandLogo && showFull && (
          <div
            className="hidden shrink-0 items-center justify-center md:flex"
            style={{
              height: 64,
              marginBottom: 12,
              // The footer's 12px gutter plus the gift card tile's own px-3,
              // so a wide logo lines up with the tile's content, not its edge.
              // A square logo is height-limited and centered, so it is unmoved.
              paddingLeft: 24,
              paddingRight: 24,
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={brandLogo}
              alt=""
              className="rounded-lg object-contain"
              style={{ height: 64, width: "auto", maxWidth: "100%", background: "rgba(255,255,255,0.08)" }}
            />
          </div>
        )}

        {/* Bottom: AI tiles (expanded only — they need the full width),
            text size, and account. Rail keeps icon-sized stand-ins
            so the footer does not disappear on collapse.

            Sized in px (not rem/zoom): this chrome must not move when the
            reader font-size preference changes. Nested zoom was close but
            still nudged Sign In by a pixel or two from rounding. */}
        <div
          className="border-t"
          style={{
            borderColor: dividerColor,
            paddingBottom: 12,
            paddingTop: 8,
            // Rail: the same 8px inset as the nav rows, so the footer's
            // hover boxes are squares too rather than edge-to-edge bands.
            paddingLeft: showFull ? 12 : 8,
            paddingRight: showFull ? 12 : 8,
            display: "flex",
            flexDirection: "column",
            gap: showFull ? 4 : 2,
          }}
          data-tour="nav-user-menu"
        >
          {showFull && (
            <div style={{ zoom: "calc(1 / var(--reader-font-scale, 1))" }}>
              <AiReviewTiles colors={{ fg, fgActive, activeBg, dividerColor, isDark }} />
            </div>
          )}
          {/* Text size scrubber. The sidebar's collapse toggle moved to the
              top of its right edge (see the top of this <aside>). */}
          <div className={cn(showFull && "flex items-center gap-2.5")}>
            <div
              className={cn(showFull && "flex min-w-0 flex-1 items-center rounded-[10px]")}
              style={showFull ? { background: footerTrackBg, height: 48 } : undefined}
            >
              <div className={cn(showFull && "min-w-0 flex-1")}>
                <FontSizeControl railMode={!showFull} />
              </div>
            </div>
          </div>
          {user ? (
            demoMode ? (
              <div
                className={cn("flex w-full items-center text-left", showFull ? "rounded-[10px]" : "rounded-lg")}
                style={{
                  color: fg,
                  gap: showFull ? 10 : undefined,
                  padding: showFull ? "0 12px" : "12px 0",
                  height: showFull ? 48 : undefined,
                  marginTop: showFull ? 6 : undefined,
                  background: showFull ? footerTrackBg : undefined,
                  justifyContent: showFull ? undefined : "center",
                }}
                title={showFull ? undefined : user.name}
              >
                <Avatar className="shrink-0" style={{ width: 28, height: 28 }}>
                  <AvatarImage src={user.image ?? undefined} alt={user.name} referrerPolicy="no-referrer" />
                  <AvatarFallback
                    style={{
                      background: isDark ? "rgba(255,255,255,0.15)" : "var(--primary-100)",
                      color: isDark ? "white" : "var(--primary-700)",
                      fontSize: 12,
                    }}
                  >
                    {user.name?.charAt(0).toUpperCase() ?? "?"}
                  </AvatarFallback>
                </Avatar>
                {showFull && (
                  <span
                    className="min-w-0 flex-1 truncate font-normal"
                    style={{ fontSize: 16 }}
                  >
                    {user.name}
                  </span>
                )}
              </div>
            ) : (
            <>
            <DropdownMenu open={accountMenuOpen} onOpenChange={setAccountMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    "flex w-full items-center text-left",
                    showFull
                      ? cn("rounded-[10px]", HOVER_LIFT)
                      : "rounded-lg transition-colors hover:bg-[var(--nav-hover-bg)]",
                  )}
                  style={{
                    color: fg,
                    gap: showFull ? 10 : undefined,
                    padding: showFull ? "0 12px" : "12px 0",
                    height: showFull ? 48 : undefined,
                    marginTop: showFull ? 6 : undefined,
                    background: showFull ? footerTrackBg : undefined,
                    justifyContent: showFull ? undefined : "center",
                  }}
                  title={showFull ? undefined : user.name}
                >
                  <Avatar className="shrink-0" style={{ width: 28, height: 28 }}>
                    <AvatarImage src={user.image ?? undefined} alt={user.name} referrerPolicy="no-referrer" />
                    <AvatarFallback
                      style={{
                        background: isDark ? "rgba(255,255,255,0.15)" : "var(--primary-100)",
                        color: isDark ? "white" : "var(--primary-700)",
                        fontSize: 12,
                      }}
                    >
                      {user.name?.charAt(0).toUpperCase() ?? "?"}
                    </AvatarFallback>
                  </Avatar>
                  {showFull && (
                    <span
                      className="min-w-0 flex-1 truncate font-normal"
                      style={{ fontSize: 16 }}
                    >
                      {user.name}
                    </span>
                  )}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side={showFull ? "top" : "right"}
                align="start"
                className="w-52 border-0 shadow-md"
              >
                {/* Platform Admin. Present only when this session's email IS
                    the env-defined PLATFORM_ADMIN_EMAIL but the session itself
                    is an ordinary district one — the operator who is both their
                    district's SUPERUSER and the platform admin, who otherwise
                    has no way from here to /platform. The server decides (and
                    hands back which sign-in to draw); this never elevates on
                    its own. It sits beside Sign Out because it is the same kind
                    of thing: leaving this session for another one. */}
                {platformSwitch && (
                  <DropdownMenuItem
                    className="gap-2 focus:bg-primary-100 focus:text-primary-900"
                    disabled={accountBusy !== null}
                    onSelect={(e) => {
                      // "return" — the self-overlay — needs no sign-in and has
                      // nothing to confirm, so do it here and hand the dialog
                      // the failure if the request doesn't land. Every other
                      // method is a re-authentication, which is the dialog's.
                      if (platformSwitch === "return") {
                        // Keep the menu open while the request runs; on
                        // success the page navigates away.
                        e.preventDefault();
                        if (accountBusyRef.current) return;
                        accountBusyRef.current = true;
                        setAccountBusy("platform");
                        void endSelfOverlay()
                          .catch(() => false)
                          .then((ok) => {
                            if (ok) return;
                            accountBusyRef.current = false;
                            setAccountBusy(null);
                            setAccountMenuOpen(false);
                            setPlatformSwitchRequested(true);
                          });
                        return;
                      }
                      setPlatformSwitchRequested(true);
                    }}
                  >
                    {accountBusy === "platform" ? (
                      <Loader2 className="size-4 animate-spin" strokeWidth={1.75} aria-hidden />
                    ) : (
                    <ShieldCheck
                      className="size-4"
                      strokeWidth={1.75}
                      // Amber while wearing the self-overlay: the one visual cue
                      // left that this session is an impersonation, now that it
                      // has no banner.
                      style={
                        platformSwitch === "return"
                          ? { color: "var(--brand-accent, #FFB92A)" }
                          : undefined
                      }
                    />
                    )}
                    Platform Admin
                  </DropdownMenuItem>
                )}
                {mcpConnectorEnabled && (
                  <DropdownMenuItem
                    className="gap-2 focus:bg-primary-100 focus:text-primary-900"
                    onSelect={() => setMcpDialogOpen(true)}
                  >
                    <Plug className="size-4" strokeWidth={1.75} />
                    Connect AI assistant
                  </DropdownMenuItem>
                )}
                {featureRequestCallEnabled && (
                  <DropdownMenuItem
                    className="gap-2 focus:bg-primary-100 focus:text-primary-900"
                    onSelect={() => setFeatureRequestDialogOpen(true)}
                  >
                    <PhoneCall className="size-4" strokeWidth={1.75} />
                    Request a feature by phone
                  </DropdownMenuItem>
                )}
                {/* Your own password. Not for the platform admin (env-only) or
                    the demo. The dialog says so when the account signs in
                    without one, and the route refuses an impersonation. */}
                {!demoMode && tenantSlug && role !== "PLATFORM_ADMIN" && (
                  <DropdownMenuItem
                    className="gap-2 focus:bg-primary-100 focus:text-primary-900"
                    onSelect={() => setPasswordDialogOpen(true)}
                  >
                    <KeyRound className="size-4" strokeWidth={1.75} />
                    Change password
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  className="gap-2 focus:bg-primary-100 focus:text-primary-900"
                  disabled={accountBusy !== null}
                  onSelect={(e) => {
                    // Stay open and show progress until the browser navigates:
                    // signing out clears a cache, fetches a CSRF token and posts
                    // a form, and the menu closing on click showed none of it.
                    // On success the flag stays set (the page is going away); it
                    // resets only if something threw before the navigation.
                    e.preventDefault();
                    if (accountBusyRef.current) return;
                    accountBusyRef.current = true;
                    setAccountBusy("signout");
                    signOut(prefix).catch((err) => {
                      console.error("[sign-out] failed:", err);
                      accountBusyRef.current = false;
                      setAccountBusy(null);
                    });
                  }}
                >
                  {accountBusy === "signout" ? (
                    <Loader2 className="size-4 animate-spin" strokeWidth={1.75} aria-hidden />
                  ) : (
                    <LogOut className="size-4" strokeWidth={1.75} />
                  )}
                  {accountBusy === "signout" ? "Signing out…" : "Sign Out"}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {/* Gift card progress, for the superusers their district signed up. */}
            <HelpRewardNavCard
              tenantSlug={tenantSlug}
              isSuperuser={role === "SUPERUSER"}
              showFull={showFull}
            />
            </>
            )
          ) : (
            <a
              data-nav-row
              href={prefixHref("/login")}
              title={showFull ? undefined : "Sign In"}
              className={cn(
                "flex items-center rounded-lg transition-colors hover:bg-[var(--nav-hover-bg)]",
                !showFull && "mx-2",
              )}
              style={{
                fontSize: 16,
                lineHeight: "20px",
                color: fg,
                gap: showFull ? 10 : undefined,
                padding: showFull ? "10px 8px" : "12px 0",
                justifyContent: showFull ? undefined : "center",
              }}
            >
              <span style={{ color: fg }}>
                <LogIn
                  className="nav-icon nav-icon-logout"
                  style={{ width: 20, height: 20 }}
                  strokeWidth={1.75}
                />
              </span>
              {showFull && <span className="font-normal whitespace-nowrap">Sign In</span>}
            </a>
          )}

          {/* The dialog behind the Platform Admin item above. It lives out here
              rather than in the menu: selecting an item unmounts
              DropdownMenuContent, which would take the dialog with it. */}
          {user && platformSwitch && (
            <PlatformAdminSwitch
              method={platformSwitch}
              email={user.email}
              requested={platformSwitchRequested}
              onRequestedChange={setPlatformSwitchRequested}
            />
          )}
          {user && mcpDialogOpen && (
            <McpConnectorDialog prefix={prefix} onClose={() => setMcpDialogOpen(false)} />
          )}
          {user && !demoMode && (passwordDialogOpen || mustChangePassword) && (
            <ChangePasswordDialog
              prefix={prefix}
              tenantSlug={tenantSlug}
              forced={mustChangePassword}
              onClose={() => setPasswordDialogOpen(false)}
              onSignOut={() => {
                signOut(prefix).catch((err) => console.error("[sign-out] failed:", err));
              }}
            />
          )}
          {user && featureRequestDialogOpen && (
            <FeatureRequestCallDialog prefix={prefix} onClose={() => setFeatureRequestDialogOpen(false)} />
          )}
        </div>
      </aside>

      {/* The side-panel rail: a tile of its own beside the nav, in the nav's
          colours, where the
          editors put their Agenda / Quality Review / AI Minutes buttons
          (SideRail in edge-tab.tsx portals them in). Its top is level with
          the page's back tile. When one of its drawers is out the drawer's
          gray frame joins its right edge — square corners there and no seam —
          and the open button's white runs across into the drawer's white
          sheet, so the two read as one card the sheet grew out of.
          Always rendered, so a page can find it; shown only while a page has
          registered one. Desktop only, like the drawers it opens. */}
      <div
        id={SIDE_RAIL_HOST_ID}
        role="toolbar"
        aria-orientation="vertical"
        aria-label="Side panels"
        className={cn(
          "fixed z-40 hidden flex-col p-1.5 transition-[left,border-radius] duration-300 ease-in-out",
          // With a sheet out, the sheet's frame carries the shadow: the rail's
          // would fall across the seam as a faint line between two grays.
          railPanelOpen ? "rounded-l-lg" : "rounded-lg shadow-[var(--shadow-sm)]",
          sideRail && "md:flex",
        )}
        style={{
          top: `calc(var(--banner-offset, 0px) + ${LEFT_DOCK_SHELL_PAD + EDGE_TAB_TOP_PX}px)`,
          bottom: LEFT_DOCK_SHELL_PAD,
          left: (railMode ? NAV_RAIL_WIDTH : PRIMARY_WIDTH) + EDGE_TAB_RAIL_GUTTER,
          width: EDGE_TAB_RAIL_WIDTH,
          // The sidebar's own colours, so it reads as a sidebar tool; the
          // open button is the sheet's white, joined onto it (edge-tab.tsx).
          background: sidebarBg,
          "--rail-fg": fg,
          "--rail-hover-bg": hoverBg,
        } as CSSProperties}
      />
    </>
  );
}
