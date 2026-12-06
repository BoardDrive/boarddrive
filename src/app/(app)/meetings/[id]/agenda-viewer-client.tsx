"use client";

import { AppBootLoader } from "@/components/app-boot-loader";
import { useState, useEffect, useCallback, useRef, useSyncExternalStore } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Loader2, Menu, X } from "lucide-react";
import { useRole } from "@/lib/role-context";
import { navPalette, resolveSidebarBg, NAV_DEFAULT_BG } from "@/lib/nav-theme";

const NOTES_SIDEBAR_BG = "#f3f3f2";
import type { Attachment, Meeting } from "@/lib/types";
import { isExternalLink } from "@/lib/storage/file-ref";
import type { MinutesDock, MinutesPanelControl } from "@/ee/client";
import { prefetchMinutesMode, clearMinutesModePrefetch } from "@/ee/client";
import { isDemoPath } from "@/lib/demo/constants";
import { useTenantApiPrefix } from "@/lib/use-tenant-api-prefix";
import { takeViewerReturn } from "@/lib/viewer-return-handoff";
import { previousPath, isSafeInternalPath } from "@/lib/nav-history";
import {
  applyFontScale,
  getFontScaleServerSnapshot,
  getFontScaleSnapshot,
  readFontScale,
  setDocumentFontScale,
  subscribeFontScale,
} from "@/lib/font-size";
import { newsreader, nunitoSans } from "@/app/fonts";
import { usesNotesLayout, viewerFontScale, viewerFontStack, type ViewerFontId } from "@/lib/viewer-font";
import AgendaSidebar from "./viewer/agenda-sidebar";
import AgendaSection from "./viewer/agenda-section";
import NotesPager from "./viewer/notes-pager";
import { notesSideRem } from "./viewer/notes-section";
import { usePaneSpan } from "./viewer/use-pane-span";
import SectionPager from "@/components/section-pager";
import AttachmentModal from "./viewer/attachment-modal";
import { MEETING_TOUR_STEPS } from "./viewer/meeting-tour-steps";
import { useAgendaNavigation } from "./viewer/use-agenda-navigation";
import { useSectionHydration } from "./viewer/use-section-hydration";
import { usePublicConfig } from "@/lib/public-config";
import { useFeature } from "@/lib/use-feature";
import { useIsMobile } from "@/lib/use-is-mobile";
import { useMeetingGuide } from "@/lib/meeting-guide-context";
import { useImmersiveMode } from "./viewer/use-immersive-mode";
import DocAccessScript from "@/components/docaccess-script";
import { DelayedLoader } from "@/components/delayed-loader";
import { resolveSectionNeighbors } from "@/lib/section-neighbors";
import {
  buildVisibleSections,
  formatDateShort,
  isPublicRole,
  PROSE_MEASURE,
  sectionShowsMotion,
  TYPE_SCALE,
  visibleSectionItems,
  VIEWER_TOKENS,
} from "./viewer/shared";

// Deferred so the agenda itself is never behind them. GuidedTour only paints
// once a tour starts; MinutesModePanel pulls the whole rich-text editor
// (~126 kB gzipped) and is reachable by two roles on Pro tenants — neither
// belongs in the bundle an anonymous visitor downloads to read an agenda.
// The `?? (() => null)` is for the OSS build, where the barrel exports null.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });
const MinutesModePanel = dynamic(
  () => import("@/ee/client").then((m) => m.MinutesModePanel ?? (() => null)),
  { ssr: false, loading: MinutesModeOpening },
);

/**
 * What a cold click on Minutes Mode shows while the panel's chunk arrives: a
 * small pill, fixed to the corner so it adds nothing to the layout the panel is
 * about to take over. Delayed like the editors' loaders, so a warm chunk never
 * flashes it.
 */
function MinutesModeOpening() {
  return (
    <DelayedLoader delayMs={200}>
      <div
        role="status"
        className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-full px-4 py-2 shadow-lg"
        style={{
          background: "var(--card)",
          color: "var(--text)",
          border: "1px solid var(--border)",
          fontSize: "0.875rem",
        }}
      >
        <Loader2 className="size-4 animate-spin" aria-hidden />
        Opening Minutes Mode…
      </div>
    </DelayedLoader>
  );
}
// Deferred for the same reason: it pulls `qrcode`, and only a superuser can
// ever open it.
const LoginHelpDialog = dynamic(() => import("./viewer/login-help-dialog"), { ssr: false });

const { shellBg } = VIEWER_TOKENS;

/**
 * Per-user layout preferences for this screen, kept in localStorage rather than
 * the tenant `settings` table on purpose: which side you write on is not board
 * policy, so it needs no writable-key entry, no migration and no write path,
 * and the cost of it not following someone to a second machine is one click.
 * Neither is a capability — nothing here is gated or sold.
 *
 * They are read in an effect, never during render: localStorage is client-only,
 * so seeding state from it directly would desync the server's first paint.
 */
const MINUTES_DOCK_KEY = "bd.viewer.minutesDock";
const SIDEBAR_COLLAPSED_KEY = "bd.viewer.sidebarCollapsed";

/** Storage throws on a disabled/full store; a layout preference is never worth taking the page down for. */
function readPref(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* ignore — the preference simply doesn't persist */
  }
}

export default function AgendaViewerClient({
  meeting: initialMeeting,
  initialLoadedSectionId,
  hasMinutes,
  publicAgendaEnabled,
  docAccessEnabled,
  viewerFont,
}: {
  meeting: Meeting;
  initialLoadedSectionId: string | null;
  hasMinutes: boolean;
  /** Whether anonymous visitors can open this agenda page (archive mode "full") — see getPublicArchiveMode(). */
  publicAgendaEnabled: boolean;
  /** District has DocAccess switched on and its agendas are public — see src/lib/docaccess.ts. */
  docAccessEnabled: boolean;
  /** District-chosen typeface for the reading column — see src/lib/viewer-font.ts. */
  viewerFont: ViewerFontId;
}) {
  const pathname = usePathname();
  const { role, districtName, brandLogo, brandDark, isMultiTenant, user } = useRole();
  const prefix = useTenantApiPrefix();
  const onDemo = isDemoPath(pathname);
  // Same rule the dashboard sidebar itself uses (nav-bar.tsx) — see
  // resolveSidebarBg. Computed here rather than read live off `--brand-dark`:
  // that live sync exists only for the settings page's own preview, which
  // never renders behind this viewer.
  const resolvedSidebarBg = resolveSidebarBg(brandDark, isMultiTenant);
  // Notes reads on warm paper; only the unbranded default is swapped, so a
  // district's chosen sidebar colour still wins.
  const sidebarBg =
    usesNotesLayout(viewerFont) && resolvedSidebarBg === NAV_DEFAULT_BG ? NOTES_SIDEBAR_BG : resolvedSidebarBg;
  const sidebarPalette = navPalette(sidebarBg);
  // Prefer the editor page we left via View (edit or an item). Fall back to
  // dashboard/archive — don't use router.back(), which can be empty for a
  // cold open or anonymous visitor. Read the handoff in an effect so SSR
  // and the first client paint agree (sessionStorage is client-only).
  const editBackHref = `${prefix}/meetings/${initialMeeting.id}/edit`;
  const defaultBackHref = onDemo
    ? editBackHref
    : user
      ? `${prefix}/dashboard`
      : `${prefix}/archive`;
  const [backHref, setBackHref] = useState(defaultBackHref);
  useEffect(() => {
    // Two sources, most specific first. The editors hand off an explicit
    // destination (the item you were editing, not merely the page you were
    // on); everything else — dashboard, archive, a link from anywhere — is
    // covered by the path the app-wide tracker recorded on the way in.
    const saved = takeViewerReturn(initialMeeting.id);
    if (saved) {
      setBackHref(saved);
      return;
    }
    if (onDemo) {
      setBackHref(editBackHref);
      return;
    }
    const here = `${prefix}/meetings/${initialMeeting.id}`;
    const came = previousPath(window.location.pathname);
    // Never point Back at this meeting's own pages: arriving from the
    // attachment route or from ?minutes=1 would otherwise make Back a no-op
    // that looks like a broken button.
    if (isSafeInternalPath(came) && !came.startsWith(here)) setBackHref(came);
  }, [initialMeeting.id, prefix, onDemo, editBackHref]);
  const isPublicView = isPublicRole(role);
  const canSeePrivate = !isPublicView;
  // Minutes Mode is on for every district; the routes behind it are
  // requireRole("SUPERUSER"), so the button asks exactly that. `minutesMode`
  // is not a district toggle and no real config sends it (useFeature reads a
  // missing entry as on) — only the /demo config does, to switch it off,
  // because the demo has no minutes screen.
  const minutesMode = useFeature(prefix, "minutesMode");
  const mayUseMinutesMode =
    minutesMode.enabled && (role === "SUPERUSER" || role === "PLATFORM_ADMIN");
  // Once step 3 is done the notes are the finalized record, not live — the same
  // rule as the Tools menu's "Capture minutes" row. Read from the status route
  // (the viewer's own meeting payload does not carry it), so until it answers
  // the door is open, and an open panel is closed again by the effect below.
  const [minutesFinished, setMinutesFinished] = useState(false);
  useEffect(() => {
    if (!mayUseMinutesMode) return;
    const controller = new AbortController();
    fetch(`${prefix}/api/meetings/${initialMeeting.id}/minutes-status`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (body?.status) setMinutesFinished(Boolean(body.status.finish?.doneAt));
      })
      .catch(() => {});
    return () => controller.abort();
  }, [mayUseMinutesMode, prefix, initialMeeting.id]);
  const canUseMinutesMode = mayUseMinutesMode && !minutesFinished;
  // Every route Login Help calls is requireRole("SUPERUSER") + requireFeature
  // ("magicLinkInvitesEnabled"), so the button asks exactly that. A board
  // president running the meeting cannot use it — deliberately, for now: a
  // sign-in link is a credential, and widening who may mint one is a
  // permissions decision rather than a layout one.
  const magicLinks = useFeature(prefix, "magicLinkInvitesEnabled");
  const canUseLoginHelp =
    magicLinks.enabled && (role === "SUPERUSER" || role === "PLATFORM_ADMIN");
  const [loginHelpOpen, setLoginHelpOpen] = useState(false);

  const router = useRouter();
  const searchParams = useSearchParams();
  const wantsMinutesMode = searchParams.get("minutes") === "1" && mayUseMinutesMode;

  const [sidebarOpen, setSidebarOpen] = useState(false);
  // Desktop-only: mobile already has its own open/close via the hamburger + X.
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // Which side of the agenda column Minutes Mode docks on. Left by default —
  // the panel is where the secretary is typing, and the agenda beside it is
  // what they're reading from. The bar's own control flips it back.
  const [minutesDock, setMinutesDock] = useState<MinutesDock>("left");

  // Restore both preferences once, after hydration.
  useEffect(() => {
    const dock = readPref(MINUTES_DOCK_KEY);
    if (dock === "left" || dock === "right") setMinutesDock(dock);
    // Persisted alongside the dock deliberately: if the side survived a reload
    // but the collapse didn't, the sidebar-collapsed layout would be something
    // you rebuild at the start of every meeting.
    if (readPref(SIDEBAR_COLLAPSED_KEY) === "1") setSidebarCollapsed(true);
  }, []);

  const toggleSidebarCollapsed = useCallback(() => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      writePref(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0");
      return next;
    });
  }, []);

  const toggleMinutesDock = useCallback(() => {
    setMinutesDock((prev) => {
      const next = prev === "left" ? "right" : "left";
      writePref(MINUTES_DOCK_KEY, next);
      return next;
    });
  }, []);
  // Same preference as the dashboard sidebar's FontSizeControl — written to
  // <html> font-size + localStorage. Immersive hides the nav that normally
  // restores it, so this surface both owns the scrubber and reapplies the
  // saved scale on mount. Reading sizes are absolute rem (READING_TYPE); rem
  // follows this preference — do not also multiply layout `t` by fontScale.
  const fontScale = useSyncExternalStore(
    subscribeFontScale,
    getFontScaleSnapshot,
    getFontScaleServerSnapshot,
  );
  useEffect(() => {
    const saved = readFontScale();
    if (saved !== null) setDocumentFontScale(saved);
  }, []);
  const onFontScaleChange = useCallback((next: number) => {
    applyFontScale(next);
  }, []);
  // The open document and the item's other documents (previous/next in the viewer).
  const [activeAttachment, setActiveAttachment] = useState<{
    list: Attachment[];
    index: number;
  } | null>(null);
  const openAttachment = useCallback((attachment: Attachment, siblings?: Attachment[]) => {
    // Only what this viewer can open: links open in a new tab instead.
    const list = (siblings ?? [attachment]).filter((a) => !!a.id && !isExternalLink(a));
    const index = list.findIndex((a) => a.id === attachment.id);
    setActiveAttachment(index >= 0 ? { list, index } : { list: [attachment], index: 0 });
  }, []);
  // Auto-open Minutes Mode when the URL carries ?minutes=1 (the link from the
  // edit page's "Create/Edit" action). Derived at first render rather than set
  // from an effect, so the panel doesn't cost an extra render pass to appear.
  const [minutesModeOpen, setMinutesModeOpen] = useState(wantsMinutesMode);
  /**
   * Open/close Minutes Mode, starting (or discarding) its data load with it.
   *
   * The request begins here rather than inside the panel so it overlaps the
   * panel's own ~373 kB chunk download instead of queueing behind it — the
   * panel then joins the same in-flight promise when it mounts. Closing drops
   * it so the next open reads the server again rather than replaying a
   * snapshot taken before this session's edits were saved.
   */
  const setMinutesMode = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) prefetchMinutesMode(prefix, initialMeeting.id);
      else clearMinutesModePrefetch();
      setMinutesModeOpen(nextOpen);
    },
    [prefix, initialMeeting.id],
  );
  // The Meeting Guide is drawn here only while Minutes Mode is open, and this
  // page drops ?minutes=1 once it has opened the panel, so it is told directly.
  const { setMinutesMode: setGuideMinutesMode } = useMeetingGuide();
  useEffect(() => {
    setGuideMinutesMode(minutesModeOpen);
    return () => setGuideMinutesMode(false);
  }, [minutesModeOpen, setGuideMinutesMode]);
  // Public preview, agenda-wide — the Board view / Public view switch lives
  // in the sidebar, above the footer divider (translate / text size / brand).
  const [publicPreview, setPublicPreview] = useState(false);

  const { meeting, loadedSectionIds, sectionsHydrating } = useSectionHydration({
    initialMeeting,
    initialLoadedSectionId,
    prefix,
  });

  const visibleSections = buildVisibleSections(meeting.sections, role, meeting.status);
  const itemCount = visibleSections.reduce((n, s) => n + s.items.length, 0);

  const {
    contentRef,
    sectionHeaderRef,
    sectionHeaderInView,
    activeSectionId,
    activeSection,
    goToSection,
    scrollToItem,
  } = useAgendaNavigation({
    sections: visibleSections,
    allSections: meeting.sections,
    keyNavDisabled: minutesModeOpen,
  });

  const sectionPending = !!activeSection && !loadedSectionIds.has(activeSection.id);

  // Finalized while the panel was opening (the ?minutes=1 link, before the
  // status answered): close it, discarding its prefetch like any close.
  useEffect(() => {
    if (minutesFinished && minutesModeOpen) setMinutesMode(false);
  }, [minutesFinished, minutesModeOpen, setMinutesMode]);

  // Strip ?minutes=1 once it has been consumed, so a refresh doesn't reopen the
  // panel on its own.
  useEffect(() => {
    if (!wantsMinutesMode) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("minutes");
    router.replace(url.pathname + (url.search ? url.search : "") + url.hash, { scroll: false });
  }, [wantsMinutesMode, router]);

  // This page renders for logged-out visitors, who cannot read an auth-gated
  // endpoint — the shared reader skips the request for them and these stay
  // false, which is what the swallowed 401 produced. Derived rather than held
  // in state: nothing else writes them, so state only added a second render.
  const publicConfig = usePublicConfig(prefix);
  const aiAttachmentSummaryEnabled = publicConfig?.aiAttachmentSummaryEnabled === true;
  const aiItemSummaryEnabled = publicConfig?.aiItemSummaryEnabled === true;
  // Never for a reader who can see private content: the script reports the
  // documents it finds on the page to DocAccess.
  const docAccessActive = docAccessEnabled && !canSeePrivate;

  useImmersiveMode();

  // One derivation for the mobile prev/next bar, the end-of-section pager, the
  // collapsed sidebar rail's copy of it, and the copy in Minutes Mode — all
  // walking the role-filtered list, so none of them can offer a section this
  // reader would be refused.
  const { prev: prevSection, next: nextSection } = resolveSectionNeighbors(
    visibleSections,
    activeSectionId,
  );

  // Shared with the collapsed sidebar rail's own Top button, so both scroll
  // the same pane the same way.
  const backToTop = () => contentRef.current?.scrollTo({ top: 0, behavior: "smooth" });

  // The agenda-wide preview only applies to someone who can see private
  // content in the first place; for a public role nothing changes.
  const agendaPreviewing = canSeePrivate && publicPreview;

  // Whether the active section rendered anything between its header rule and
  // the pager below — an empty section (no visible items, no motion tile)
  // has nothing for the pager's own top rule to separate, so drawing it too
  // reads as one rule doubled rather than two meaningful ones.
  const activeSectionHasVisibleContent =
    !!activeSection &&
    (visibleSectionItems(activeSection, canSeePrivate, agendaPreviewing).length > 0 ||
      sectionShowsMotion(activeSection, role, agendaPreviewing));

  // Side padding of the reading column. It must stay wider than the
  // closed-session header's tint, which reaches out past the text (see
  // AgendaSection) — at 0.6875t the tint overran it and sat flush against the
  // sidebar on desktop and the screen edge on a phone. Minutes Mode docks this
  // column beside its own resize handle and keeps its roomier 1.875t.
  const isMobile = useIsMobile();
  const notesLayout = usesNotesLayout(viewerFont);
  // Notes + Minutes Mode (desktop, where the panel exists): one pager floats
  // over both panes, and the item being minuted is outlined on the agenda.
  const sharedPager = notesLayout && minutesModeOpen && !isMobile;
  const [minutesActiveItemId, setMinutesActiveItemId] = useState<string | null>(null);
  const [minutesSectionActive, setMinutesSectionActive] = useState(false);
  const minutesControl = useRef<MinutesPanelControl | null>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const paneSpan = usePaneSpan(rowRef, contentRef, sharedPager);
  // Through the panel when it is open, so pending minutes save and its scroll
  // position is remembered, exactly as its own pager did.
  const sharedNavigate = (sectionId: string, direction: "prev" | "next") =>
    minutesControl.current ? minutesControl.current.navigate(sectionId, direction) : goToSection(sectionId, direction);
  const sharedBackToTop = () => {
    backToTop();
    minutesControl.current?.scrollToTop();
  };
  const horizontalGutterRem = (minutesModeOpen ? 1.875 : isMobile ? 1 : 1.5) * TYPE_SCALE;

  return (
    // Fixed to the viewport so the document behind it cannot grow a second
    // scrollbar (h-dvh inside #main-content was still letting the page scroll
    // into blank space below the pane).
    <div
      // nunitoSans.variable here, not only on the reading column: the Notes
      // sidebar and Minutes Mode panel set titles in it too.
      className={`${nunitoSans.variable} fixed inset-x-0 bottom-0 top-[var(--banner-offset,0px)] z-20 flex flex-col overflow-hidden`}
      style={{ background: shellBg }}
    >
      {docAccessActive && <DocAccessScript />}
      {/* Skip past the table-of-contents sidebar straight to the agenda content.
          Off-screen until keyboard focus (see .skip-to-content in globals.css). */}
      <a href="#agenda-content" className="skip-to-content">
        Skip to agenda content
      </a>

      {meeting.status !== "PUBLISHED" && (
        <div
          className="shrink-0 px-4 py-3 text-center font-bold uppercase tracking-wider"
          style={{
            background: "var(--warning-bg)",
            color: "var(--warning)",
            fontSize: "0.9375rem",
            letterSpacing: "0.1em",
          }}
        >
          Preview Agenda — Meeting Not Published
        </div>
      )}

      <div
        ref={rowRef}
        className="flex flex-col md:flex-row flex-1 min-h-0 overflow-hidden"
        style={{ background: shellBg }}
      >
        {/* Mobile: persistent header + section nav, sticky at top */}
        <div className="md:hidden sticky top-0 z-30 shrink-0" style={{ background: "var(--card)" }}>
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: "1px solid var(--border-light)" }}
          >
            <button
              className="flex items-center gap-2 min-w-0 flex-1 mr-3"
              style={{ color: "var(--primary-700)", fontSize: "0.9375rem", fontWeight: 600 }}
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label="Toggle agenda"
            >
              <Menu className="w-5 h-5 shrink-0" strokeWidth={2} />
              <span className="truncate text-left">
                {sectionHeaderInView
                  ? formatDateShort(meeting.date)
                  : (activeSection?.title ?? formatDateShort(meeting.date))}
              </span>
            </button>
            <Link
              href={backHref}
              className="p-1.5 rounded-lg transition-colors"
              style={{ color: "var(--text-muted)" }}
              aria-label="Go back"
            >
              <X className="w-5 h-5" strokeWidth={2} />
            </Link>
          </div>
        </div>

        <AgendaSidebar
          meeting={meeting}
          sections={visibleSections}
          activeSectionId={activeSectionId}
          onSelectSection={(id) => {
            goToSection(id);
            setSidebarOpen(false);
          }}
          open={sidebarOpen}
          backHref={backHref}
          prefix={prefix}
          hasMinutes={hasMinutes}
          canUseMinutesMode={canUseMinutesMode}
          minutesModeOpen={minutesModeOpen}
          onToggleMinutesMode={() => setMinutesMode(!minutesModeOpen)}
          canUseLoginHelp={canUseLoginHelp}
          onOpenLoginHelp={() => setLoginHelpOpen(true)}
          fontScale={fontScale}
          onFontScaleChange={onFontScaleChange}
          districtName={districtName}
          brandLogo={brandLogo}
          sidebarBg={sidebarBg}
          palette={sidebarPalette}
          canSeePrivate={canSeePrivate}
          showVisibilityToggle={publicAgendaEnabled}
          publicPreview={publicPreview}
          onPublicPreviewChange={setPublicPreview}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapsed}
          prevSection={prevSection}
          nextSection={nextSection}
          onNavigateSection={goToSection}
          onBackToTop={backToTop}
          notes={notesLayout}
        />

        {/* The collapsed state's own controls — including the button that
            expands it again — live in AgendaSidebar's rail (it renders one
            instead of hiding itself), so there is nothing to draw here. */}

        {/* Main content — continuous scroll. Transparent over the shared shell
            ground (same grey that shows in the sidebar float gutter). Mobile pb
            clears the fixed prev/next bar (was a spacer div that inflated
            scrollHeight). */}
        <div
          ref={contentRef}
          id="agenda-content"
          tabIndex={-1}
          // md:order-2 is what lets the minutes panel sit on either side of this
          // column without moving in the DOM — a real reorder would remount the
          // panel and throw away in-progress minutes. The sidebar keeps the
          // default order 0, so it stays leftmost either way.
          className={`${newsreader.variable} ${nunitoSans.variable} flex-1 min-w-0 min-h-0 overflow-y-auto agenda-scroll md:order-2 md:flex md:flex-col max-md:pb-[calc(4.5rem+env(safe-area-inset-bottom,0px))] ${sidebarOpen ? "hidden" : ""}`}
          // The district's chosen reading face (Settings → Branding). Two
          // settings, both needed: `fontFamily` for everything that inherits, and
          // `--font-body` re-pointed for the few elements that name it themselves
          // (section and item titles). `newsreader.variable` above is what makes
          // that face's variable resolvable inside this subtree.
          // `--reading-scale` sizes the reading type so every face reads at
          // Inter's size (see viewerFontScale).
          style={{
            fontFamily: viewerFontStack(viewerFont),
            ["--font-body" as string]: viewerFontStack(viewerFont),
            ["--reading-scale" as string]: viewerFontScale(viewerFont),
            // Notes reads on white, like a page, rather than on the shell's
            // soft grey; the sidebar keeps the grey either way.
            ...(notesLayout ? { background: "var(--card)" } : {}),
          }}
        >
          {sectionPending || (sectionsHydrating && itemCount === 0) ? (
            // The same mark as the cold-start loader, sized to this pane.
            <AppBootLoader fill="container" />
          ) : itemCount === 0 ? (
            <div
              className="flex items-center justify-center h-full"
              style={{ color: "var(--text-light)" }}
            >
              <div className="text-center">
                <svg
                  className="w-14 h-14 mx-auto mb-3"
                  style={{ color: "var(--border)" }}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  strokeWidth="1"
                >
                  <path d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                <p style={{ fontSize: "1.0625rem" }}>No agenda items available.</p>
              </div>
            </div>
          ) : activeSection ? (
            <>
              {/* The visibility toggle that used to ride on AgendaSection
                  (publicPreview / onPublicPreviewChange / showVisibilityToggle)
                  moved into the sidebar, so those props are gone from this
                  call — AgendaSection no longer declares them. */}
              <AgendaSection
                section={activeSection}
                t={TYPE_SCALE}
                role={role}
                canSeePrivate={canSeePrivate}
                agendaPreviewing={agendaPreviewing}
                horizontalGutterRem={horizontalGutterRem}
                notes={notesLayout}
                minutesActiveItemId={sharedPager ? minutesActiveItemId : null}
                minutesSectionActive={sharedPager && minutesSectionActive}
                aiItemSummaryEnabled={aiItemSummaryEnabled}
                aiAttachmentSummaryEnabled={aiAttachmentSummaryEnabled}
                docAccessActive={docAccessActive}
                onOpenAttachment={openAttachment}
                headerRef={sectionHeaderRef}
              />
              {/* Floats at the bottom of the reading pane, right-aligned: sticky to
                  the bottom of the scrolling column, and `mt-auto` (the column is
                  a flex column from md up) so a section too short to scroll still
                  has it at the bottom of the screen instead of right under the
                  last item. A fade of the page colour sits behind it so text
                  does not run into the buttons as it passes underneath.
                  Hidden on mobile: the fixed bottom bar below already covers
                  Previous/Next there, and Top is one thumb-scroll away. */}
              <div
                className="sticky bottom-0 z-10 mt-auto hidden md:block"
                style={
                  notesLayout
                    ? {
                        // The Notes capsule spans the reading column, so it takes
                        // the column's own side padding, and its reading face.
                        padding: `${1.75 * TYPE_SCALE}rem ${notesSideRem(horizontalGutterRem, isMobile)}rem 1.25rem`,
                        background: "linear-gradient(to top, var(--card) 55%, transparent)",
                      }
                    : {
                        padding: `${1.5 * TYPE_SCALE}rem ${horizontalGutterRem}rem ${1.125 * TYPE_SCALE}rem`,
                        background: "linear-gradient(to top, var(--surface) 60%, transparent)",
                        // Last / Top / Next stay in Inter: they are controls, and the
                        // column's serif is for what is being read.
                        fontFamily: "var(--font-inter), system-ui, sans-serif",
                      }
                }
              >
                {sharedPager ? (
                  // The shared pager floats over both panes (below); this keeps
                  // the room it covers, so the last item still scrolls clear.
                  <div aria-hidden style={{ height: "3.5rem" }} />
                ) : notesLayout ? (
                  <NotesPager
                    prev={prevSection}
                    next={nextSection}
                    onNavigate={goToSection}
                    onBackToTop={backToTop}
                  />
                ) : (
                  <SectionPager
                    align="end"
                    prev={prevSection}
                    next={nextSection}
                    t={TYPE_SCALE}
                    onNavigate={goToSection}
                    onBackToTop={backToTop}
                  />
                )}
              </div>
            </>
          ) : null}
        </div>

        {minutesModeOpen && (
          <MinutesModePanel
            meeting={meeting}
            prefix={prefix}
            activeSectionId={activeSectionId}
            nextSection={nextSection}
            onNavigateSection={goToSection}
            // setMinutesMode, not setMinutesModeOpen: closing also discards the
            // prefetched payload so the next open reads the server again.
            onClose={() => setMinutesMode(false)}
            dock={minutesDock}
            onToggleDock={toggleMinutesDock}
            notes={notesLayout}
            sharedPager={sharedPager}
            controlRef={minutesControl}
            onActiveItemChange={setMinutesActiveItemId}
            onSectionActiveChange={setMinutesSectionActive}
            // Moving to another item in the minutes brings the agenda along:
            // that item to the top of the reading column (the section's own
            // notes: back to the section heading).
            onItemPicked={scrollToItem}
            onSectionPicked={backToTop}
          />
        )}


        {loginHelpOpen && (
          <LoginHelpDialog
            prefix={prefix}
            actorRole={role}
            districtName={districtName}
            onClose={() => setLoginHelpOpen(false)}
          />
        )}
      </div>

      {sharedPager && paneSpan && activeSection && (
        // One pager for the agenda and the minutes beside it, centred over
        // the two together. A child of this outer frame, NOT of the row: the
        // Minutes panel sizes itself from the widths of the row's other
        // children, and a bar spanning both panes counted there left it no
        // room at all. The frame and the row share their left and right
        // edges, so the row's measured span still places it. The wrapper
        // ignores the pointer so both panes stay usable around the bar.
        <div
          className="pointer-events-none absolute bottom-0 z-30"
          style={{ left: paneSpan.left, right: paneSpan.right, padding: "1.75rem 1rem 1.25rem" }}
        >
          <div className="pointer-events-auto">
            <NotesPager
              prev={prevSection}
              next={nextSection}
              onNavigate={sharedNavigate}
              onBackToTop={sharedBackToTop}
              maxWidth="40rem"
              align="center"
            />
          </div>
        </div>
      )}

      {!sidebarOpen && (
        <div
          className="md:hidden fixed bottom-0 left-0 right-0 z-30 flex items-center justify-between px-4 py-4"
          style={{
            background: "var(--primary-900, #002045)",
            color: "white",
            paddingBottom: "calc(1rem + env(safe-area-inset-bottom, 0px))",
          }}
        >
          <button
            onClick={() => prevSection && goToSection(prevSection.id, "prev")}
            disabled={!prevSection}
            // Explicit label so the control has an accessible name even in its
            // disabled/first-section state, when the visible span is empty.
            aria-label={prevSection ? `Previous section: ${prevSection.title}` : "Previous section"}
            className="flex items-center gap-1.5 transition-colors disabled:opacity-25"
            style={{ color: "white", fontSize: "0.875rem", fontWeight: 700, maxWidth: "45%" }}
          >
            <ChevronLeft className="w-4 h-4 shrink-0" strokeWidth={2.5} />
            <span className="truncate">{prevSection ? prevSection.title : ""}</span>
          </button>
          <button
            onClick={() => nextSection && goToSection(nextSection.id, "next")}
            disabled={!nextSection}
            aria-label={nextSection ? `Next section: ${nextSection.title}` : "Next section"}
            className="flex items-center gap-1.5 transition-colors disabled:opacity-25"
            style={{ color: "white", fontSize: "0.875rem", fontWeight: 700, maxWidth: "45%" }}
          >
            <span className="truncate">{nextSection ? nextSection.title : ""}</span>
            <ChevronRight className="w-4 h-4 shrink-0" strokeWidth={2.5} />
          </button>
        </div>
      )}

      <GuidedTour
        tourId="meeting-view"
        steps={MEETING_TOUR_STEPS}
        sidebarOffset={false}
        eventName="start-tour"
      />

      {activeAttachment && (
        <AttachmentModal
          attachment={activeAttachment.list[activeAttachment.index]}
          navigation={
            activeAttachment.list.length > 1
              ? {
                  index: activeAttachment.index,
                  total: activeAttachment.list.length,
                  onPrev: () =>
                    setActiveAttachment((s) => s && { ...s, index: Math.max(0, s.index - 1) }),
                  onNext: () =>
                    setActiveAttachment(
                      (s) => s && { ...s, index: Math.min(s.list.length - 1, s.index + 1) },
                    ),
                }
              : undefined
          }
          summaryEnabled={aiAttachmentSummaryEnabled}
          onClose={() => setActiveAttachment(null)}
        />
      )}
    </div>
  );
}
