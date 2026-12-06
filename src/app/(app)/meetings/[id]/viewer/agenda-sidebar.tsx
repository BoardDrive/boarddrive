"use client";

import { useEffect, useRef, type CSSProperties } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  KeyRound,
  Lock,
  PanelLeftClose,
  PanelLeftOpen,
  ScrollText,
  Type,
} from "lucide-react";
import type { Meeting, Section } from "@/lib/types";
import TranslatePageControl from "@/components/translate-page-control";
import { FontSizeSlider } from "@/components/font-size-control";
import { RailLabel } from "@/components/nav-rail-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { NAV_RAIL_WIDTH } from "@/lib/ai-review-context";
import type { NavPalette } from "@/lib/nav-theme";
import type { PagerSection } from "@/lib/section-neighbors";
import { cn } from "@/lib/utils";
import { viewerFontStack } from "@/lib/viewer-font";
import { HOVER_LIFT } from "@/components/ui/button";

/**
 * The sidebar sizes in px, so the reader's text size (which scales <html>)
 * does not resize it or move its controls between rapid A+/A- clicks.
 * Tailwind v4 derives spacing, type and radii from these variables.
 */
const FIXED_SIZE_VARS = {
  "--spacing": "4px",
  "--text-sm": "14px",
  "--text-base": "16px",
  "--radius-md": "6px",
  "--radius-lg": "8px",
  "--radius-xl": "12px",
} as CSSProperties;

/** One geometry for every icon target in the collapsed rail. */
const railButtonClass =
  `flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${HOVER_LIFT}`;

/** The collapsed rail's pager buttons: the Notes pager's halves, stood on end. */
const pagerButtonClass =
  "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors hover:bg-black/[0.04] text-[var(--text-muted)]";

/**
 * One geometry for both halves of the action row, so they stay the same height
 * whether the row holds one button or two. `flex-1 min-w-0` is what makes a
 * lone button span the sidebar without a second rule.
 */
// text-base/font-normal, not text-sm/font-semibold: every label in this
// sidebar is set at the dashboard sidebar's one size and weight (1rem / 400 —
// see nav-bar.tsx's nav links and its account button), so the section list and
// the controls above and below it read as one nav rather than three.
const sidebarActionClass = `flex-1 min-w-0 flex items-center justify-center gap-1 px-1 py-2.5 rounded-lg font-normal text-base leading-tight ${HOVER_LIFT}`;

function VisibilityToggle({
  publicPreview,
  onChange,
  fg,
  trackBg,
}: {
  publicPreview: boolean;
  onChange: (next: boolean) => void;
  fg: string;
  /** One step off the sidebar fill — `--surface-container-low` is the same
   *  grey as `NAV_DEFAULT_BG`, so a transparent inactive half vanished into it. */
  trackBg: string;
}) {
  return (
    <div
      className="flex w-full items-stretch rounded-[10px] p-[3px]"
      style={{ background: trackBg }}
      role="group"
      aria-label="Agenda visibility"
      data-tour="meeting-visibility-toggle"
    >
      {([false, true] as const).map((preview) => (
        <button
          key={String(preview)}
          type="button"
          onClick={() => onChange(preview)}
          aria-pressed={publicPreview === preview}
          className="flex h-9 flex-1 items-center justify-center rounded-lg px-1.5 transition-colors"
          style={{
            fontSize: "15px",
            fontWeight: publicPreview === preview ? 500 : 400,
            lineHeight: 1.25,
            color: publicPreview === preview ? "#fff" : fg,
            background: publicPreview === preview ? "#17171a" : "transparent",
          }}
        >
          {preview ? "Public view" : "Board view"}
        </button>
      ))}
    </div>
  );
}

interface AgendaSidebarProps {
  meeting: Meeting;
  sections: Section[];
  activeSectionId: string | null;
  onSelectSection: (id: string) => void;
  open: boolean;
  backHref: string;
  prefix: string;
  hasMinutes: boolean;
  canUseMinutesMode: boolean;
  minutesModeOpen: boolean;
  onToggleMinutesMode: () => void;
  /** Superuser magic-link tools — see login-help-dialog. */
  canUseLoginHelp: boolean;
  onOpenLoginHelp: () => void;
  fontScale: number;
  onFontScaleChange: (next: number) => void;
  districtName?: string | null;
  brandLogo?: string | null;
  /** Same background the dashboard sidebar paints itself with — a district's
   *  brand colour, or the shared default grey. See nav-theme.ts. */
  sidebarBg: string;
  /** Foreground/divider/hover colours derived from `sidebarBg` — `navPalette(sidebarBg)`. */
  palette: NavPalette;
  /**
   * Show the translate control. Defaults to true, so existing callers are
   * unaffected.
   *
   * Off for a closed internal surface that does not want the feature:
   * `TranslatePageControl` injects a script from translate.google.com — a
   * third-party request on a page showing draft board agendas, for a control
   * nobody there will use.
   */
  showTranslate?: boolean;
  /** The reader's role can see private content at all. */
  canSeePrivate: boolean;
  /**
   * Whether to offer the Board view / Public view switch.
   *
   * Asks whether the product HAS a public surface to preview — a caller
   * without one would toggle between two identical views. Distinct from
   * `canSeePrivate`, which asks what this reader may see; a caller with
   * nothing private sets that true, and that alone would otherwise render
   * this switch.
   */
  showVisibilityToggle: boolean;
  publicPreview: boolean;
  onPublicPreviewChange: (next: boolean) => void;
  /** Whether the desktop sidebar is collapsed. No effect on mobile, which has its own open/close via the hamburger + X. */
  collapsed: boolean;
  onToggleCollapse: () => void;
  /**
   * The collapsed rail's own copy of the end-of-section pager (Top / Last /
   * Next) — collapsing gives up the numbered section list, so this is the
   * only way to move between sections without expanding back out.
   */
  prevSection: PagerSection | null;
  nextSection: PagerSection | null;
  onNavigateSection: (sectionId: string, direction: "prev" | "next") => void;
  onBackToTop: () => void;
  /**
   * The district reads in the Notes style (`usesNotesLayout`): the sidebar
   * takes the reading face, and the current section is a tinted, bold row
   * rather than a raised card with a dot.
   */
  notes?: boolean;
}

export default function AgendaSidebar({
  meeting,
  sections,
  activeSectionId,
  onSelectSection,
  open,
  backHref,
  prefix,
  hasMinutes,
  canUseMinutesMode,
  minutesModeOpen,
  onToggleMinutesMode,
  canUseLoginHelp,
  onOpenLoginHelp,
  fontScale,
  onFontScaleChange,
  districtName,
  brandLogo,
  sidebarBg,
  palette,
  showTranslate = true,
  canSeePrivate,
  showVisibilityToggle,
  publicPreview,
  onPublicPreviewChange,
  collapsed,
  onToggleCollapse,
  prevSection,
  nextSection,
  onNavigateSection,
  onBackToTop,
  notes = false,
}: AgendaSidebarProps) {
  const navRef = useRef<HTMLElement>(null);
  const { fg, fgActive, dividerColor, hoverBg } = palette;
  // Notes: a flat tint for the current section (navy on a light sidebar, white
  // on a district's dark brand colour) instead of the raised white card.
  const activeBg = palette.isDark ? "rgba(255,255,255,0.20)" : "rgba(26,54,93,0.16)";
  const activeAccent = palette.isDark ? "#fff" : "#1a365d";
  const trackBg = palette.isDark ? "rgba(255,255,255,0.14)" : "var(--surface-container-highest, #e0e3e5)";
  const selectSurface = palette.isDark
    ? { background: "rgba(255,255,255,0.08)", borderColor: dividerColor }
    : { background: "#fff", borderColor: "#d8dadd" };

  // Scroll the active section into view when the mobile sidebar opens.
  useEffect(() => {
    if (!open || !navRef.current) return;
    navRef.current.querySelector<HTMLElement>("[data-toc-active='true']")?.scrollIntoView({
      block: "nearest",
    });
  }, [open]);

  const dateLine = `${new Date(meeting.date + "T00:00:00").toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  })}${meeting.time ? ` · ${meeting.time}` : ""}`;

  const hasVisibilityToggle = canSeePrivate && showVisibilityToggle;

  return (
    <>
    {/* Collapsed desktop rail — the same idea as the dashboard sidebar's own
        rail mode (nav-bar.tsx): collapsing swaps labels for icons rather than
        removing the sidebar, so the actions stay reachable and the column
        keeps a fixed edge for the content to sit against. Only the section
        list is actually given up. `collapsed` is desktop-only — the mobile
        drawer is driven by `open` and is unaffected, so this is md-and-up. */}
    {collapsed && (
      <aside
        className="hidden md:flex flex-col shrink-0 self-stretch items-center overflow-hidden"
        style={{ ...FIXED_SIZE_VARS, width: NAV_RAIL_WIDTH, background: sidebarBg }}
        aria-label="Agenda sidebar, collapsed"
      >
        {/* Mirrors the expanded sidebar's header block, down to the divider
            under it, so expanding moves these controls rather than redrawing
            them somewhere new. */}
        <div
          className="flex w-full shrink-0 flex-col items-center gap-2 px-2 py-3"
          style={{ borderBottom: `1px solid ${dividerColor}` }}
        >
          {/* Expands — it does NOT go back, which is what the same arrow does
              one state over in the expanded header.
              A left arrow at the head of a collapsed rail reads as "open this
              out", and that is what people reached for it expecting. Wired to
              Back it answered by leaving the meeting entirely: the worst
              possible response to a misread, and during a live meeting the
              one that costs the most to undo. Going back is now an
              expanded-state action — one extra click, and only ever on
              purpose. */}
          <RailLabel show label="Expand sidebar">
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              aria-expanded={false}
              className={cn(railButtonClass, "hover:bg-black/5")}
              style={{ background: "rgba(0,0,0,0.06)", color: fg }}
            >
              <ArrowLeft className="w-5 h-5" strokeWidth={2} />
            </button>
          </RailLabel>
          {canUseMinutesMode && (
            // Keeps its filled-primary identity from the expanded sidebar
            // rather than flattening into a plain rail icon — it is the
            // primary action of this screen, and the rail is where it is
            // hardest to find by scanning.
            <RailLabel
              show
              label={minutesModeOpen ? "Close Minutes" : "Minutes"}
            >
              <button
                type="button"
                onClick={onToggleMinutesMode}
                aria-pressed={minutesModeOpen}
                aria-label={
                  minutesModeOpen ? "Close Minutes" : "Minutes"
                }
                className={cn(railButtonClass, "text-white hover:bg-primary-800")}
                style={{
                  background: minutesModeOpen ? "var(--primary-700)" : "var(--primary-900)",
                }}
              >
                <ScrollText aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
              </button>
            </RailLabel>
          )}
          {canUseLoginHelp && (
            <RailLabel show label="Login Help">
              <button
                type="button"
                onClick={onOpenLoginHelp}
                aria-label="Login Help"
                className={railButtonClass}
                style={{
                  background: "var(--surface-container-lowest)",
                  color: "var(--primary-900)",
                }}
              >
                <KeyRound className="w-4 h-4" strokeWidth={1.75} />
              </button>
            </RailLabel>
          )}
        </div>

        {/* The section pager's Top/Last/Next, icon-only — the same black
            pill as the expanded pager under each section's content
            (section-pager.tsx's PILL_BG), since the numbered list this rail
            gave up was the other way to reach them. */}
        <div className="flex w-full shrink-0 flex-col items-center px-2 py-3">
          <div
            className="flex flex-col items-center"
            style={{
              padding: "4px",
              background: "var(--card)",
              border: "1px solid var(--border-light)",
              borderRadius: "16px",
              boxShadow: "0 4px 16px rgba(0,32,69,0.10), 0 1px 3px rgba(0,32,69,0.06)",
            }}
          >
            <RailLabel show label={prevSection ? `Previous section: ${prevSection.title}` : "No previous section"}>
              <button
                type="button"
                disabled={!prevSection}
                onClick={() => prevSection && onNavigateSection(prevSection.id, "prev")}
                aria-label={prevSection ? `Previous section: ${prevSection.title}` : "No previous section"}
                className={cn(pagerButtonClass, "disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent")}
              >
                <ChevronLeft aria-hidden className="w-5 h-5" strokeWidth={1.8} />
              </button>
            </RailLabel>
            <span aria-hidden className="shrink-0" style={{ height: "1px", width: "24px", margin: "2px 0", background: "var(--border-light)" }} />
            <RailLabel show label="Top">
              <button type="button" onClick={onBackToTop} aria-label="Top" className={pagerButtonClass}>
                <ArrowUp aria-hidden className="w-[18px] h-[18px]" strokeWidth={1.8} />
              </button>
            </RailLabel>
            <span aria-hidden className="shrink-0" style={{ height: "1px", width: "24px", margin: "2px 0", background: "var(--border-light)" }} />
            <RailLabel show label={nextSection ? `Next section: ${nextSection.title}` : "No next section"}>
              <button
                type="button"
                disabled={!nextSection}
                onClick={() => nextSection && onNavigateSection(nextSection.id, "next")}
                aria-label={nextSection ? `Next section: ${nextSection.title}` : "No next section"}
                className={cn(pagerButtonClass, "disabled:opacity-40 disabled:cursor-default disabled:hover:bg-transparent")}
              >
                <ChevronRight aria-hidden className="w-5 h-5" strokeWidth={1.8} />
              </button>
            </RailLabel>
          </div>
        </div>

        <div className="flex-1" />

        {/* And the footer block, likewise — text size then the collapse
            toggle, in the same order and above the same rule. */}
        <div
          className="flex w-full shrink-0 flex-col items-center gap-2 px-2 py-3"
          style={{ borderTop: `1px solid ${dividerColor}` }}
        >
          {/* No RailLabel here: the trigger is already a DropdownMenuTrigger,
              and nesting a Tooltip trigger inside it gives one element two
              controllers fighting over the same ref. `title` carries the
              label instead — the same trade FontSizeControl's own rail mode
              makes (font-size-control.tsx). */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                title="Text size"
                aria-label={`Text size ${Math.round(fontScale * 100)}%`}
                className={cn(railButtonClass, "hover:bg-black/5")}
                style={{ color: fg }}
              >
                <Type style={{ width: 20, height: 20 }} strokeWidth={1.75} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              side="right"
              align="end"
              className="border-0 shadow-md"
              style={{ width: 208, padding: 8 }}
            >
              <FontSizeSlider
                scale={fontScale}
                onChange={onFontScaleChange}
                fg="var(--text)"
                track="color-mix(in srgb, var(--text-muted) 45%, transparent)"
                className="flex items-center"
              />
            </DropdownMenuContent>
          </DropdownMenu>
          <RailLabel show label="Expand sidebar">
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Expand sidebar"
              aria-expanded={false}
              className={cn(railButtonClass, "h-12 w-12 hover:bg-black/5")}
              style={{ color: fg }}
            >
              <PanelLeftOpen className="w-[22px] h-[22px]" strokeWidth={1.75} />
            </button>
          </RailLabel>
        </div>
      </aside>
    )}

    {/* Flush edge to edge on both breakpoints — same treatment as the app's
        own dashboard sidebar (nav-bar.tsx), not a floating card with a gutter. */}
    <div
      className={`flex flex-col shrink-0 min-h-0 w-full md:w-auto md:self-stretch ${open ? "" : "max-md:hidden"} ${collapsed ? "md:hidden" : ""}`}
    >
      {/* flex-1 at every breakpoint — the sidebar always fills the full
          height its stretched wrapper is given, so the nav list's own
          flex-auto has real slack to grow into and the visibility toggle +
          footer below it land at the true bottom of the viewport instead of
          just under the last section link. */}
      <aside
        className="flex flex-col flex-1 min-h-0 w-full md:w-[340px] md:border-r overflow-hidden"
        style={{
          ...FIXED_SIZE_VARS,
          background: sidebarBg,
          borderColor: dividerColor,
          ...(notes ? { fontFamily: viewerFontStack("notes") } : {}),
        }}
      >
        <div className="shrink-0" style={{ borderBottom: `1px solid ${dividerColor}` }}>
          {meeting.status === "PUBLISHED" && hasMinutes && (
            <div className="md:hidden px-5 pb-3">
              <Link
                href={`${prefix}/meetings/${meeting.id}/minutes-review`}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg font-normal text-base"
                style={{ background: "var(--accent-600)", color: "white" }}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
                </svg>
                Generate AI Minute Maker
              </Link>
            </div>
          )}
          <div className="hidden md:block">
            <div className="pl-3 pr-4 pt-[18px] pb-4 flex items-start gap-3" data-tour="meeting-info">
              <Link
                href={backHref}
                className={`inline-flex items-center justify-center shrink-0 ${HOVER_LIFT}`}
                style={{
                  background: "rgba(0,0,0,0.06)",
                  color: fg,
                  width: "48px",
                  height: "48px",
                  borderRadius: 10,
                }}
                aria-label="Go back"
              >
                <ArrowLeft className="w-5 h-5" strokeWidth={2} />
              </Link>
              <div className="flex-1 min-w-0">
                <h1 className="font-bold leading-[1.3]" style={{ color: fgActive, fontSize: "18px" }}>
                  {meeting.title}
                </h1>
                <div className="leading-[1.4]" style={{ color: fg, fontSize: "14px" }}>
                  {dateLine}
                </div>
                {meeting.location && (
                  <div className="leading-[1.4]" style={{ color: fg, opacity: 0.8, fontSize: "14px" }}>
                    {meeting.location}
                  </div>
                )}
              </div>
            </div>
            {(canUseMinutesMode || canUseLoginHelp) && (
              // Split in half only when there are two buttons to split
              // between. The two ride different gates — role alone, and role
              // plus the magicLinkInvitesEnabled district toggle — so a half-
              // width button sitting beside nothing is a reachable state, and
              // the lone survivor takes the row instead.
              <div className="px-3 pt-1 pb-3 flex gap-1.5">
                {canUseMinutesMode && (
                  <button
                    onClick={onToggleMinutesMode}
                    className={`${sidebarActionClass} text-white hover:bg-primary-800`}
                    style={{
                      background: minutesModeOpen ? "var(--primary-700)" : "var(--primary-900)",
                    }}
                    aria-pressed={minutesModeOpen}
                    aria-label={
                      minutesModeOpen ? "Close Minutes" : "Minutes"
                    }
                  >
                    <ScrollText aria-hidden className="size-4 shrink-0" strokeWidth={1.75} />
                    {/* Label stays put: a label that changes width under the
                        cursor is worse than a fill that changes. aria-pressed
                        carries the state either way. */}
                    Minutes
                  </button>
                )}
                {canUseLoginHelp && (
                  <button
                    onClick={onOpenLoginHelp}
                    className={sidebarActionClass}
                    style={{
                      background: "var(--surface-container-lowest)",
                      color: "var(--primary-900)",
                    }}
                  >
                    <KeyRound className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                    Login Help
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <nav
          data-tour="meeting-agenda-nav"
          ref={navRef}
          aria-label="Agenda sections"
          className="flex-auto min-h-0 overflow-y-auto agenda-scroll"
        >
          <ul className="list-none m-0 p-0">
            {sections.map((section) => {
              const isActive = section.id === activeSectionId;
              return (
                <li key={section.id} className="agenda-toc-item">
                  <button
                    onClick={(e) => {
                      onSelectSection(section.id);
                      e.currentTarget.blur();
                    }}
                    data-toc-active={isActive ? "true" : undefined}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={section.isPrivate ? `${section.title} (private section)` : undefined}
                    className="w-full text-left min-h-[52px] py-2.5 pl-[18px] pr-4 flex items-center gap-2.5 transition-colors"
                    style={{
                      color: isActive ? fgActive : fg,
                      background: isActive ? activeBg : "transparent",
                      boxShadow: isActive ? `inset 3px 0 0 ${activeAccent}` : undefined,
                      borderBottom: `1px solid ${dividerColor}`,
                    }}
                    onMouseEnter={(e) => {
                      if (!isActive) e.currentTarget.style.background = hoverBg;
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.background = isActive ? activeBg : "transparent";
                    }}
                  >
                    <span
                      className={cn("min-w-0 flex-1 leading-[1.35]", isActive ? "font-bold" : "font-medium")}
                      style={{ fontSize: "1rem" }}
                    >
                      {section.title}
                    </span>
                    {section.isPrivate && (
                      <span
                        data-tour="meeting-private-marker"
                        className="inline-flex items-center justify-center shrink-0 ml-auto"
                        style={{ background: "var(--private)", width: "22px", height: "22px", borderRadius: 6 }}
                        aria-hidden
                      >
                        <Lock className="w-3 h-3" style={{ color: "white" }} strokeWidth={2.5} />
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        {/* Same bottom chrome shape as the dashboard sidebar (nav-bar.tsx):
            one bordered footer, stacked rows, text size + collapse sharing
            the last one. */}
        <div
          className="shrink-0 p-3 flex flex-col gap-2.5"
          style={{ borderTop: `1px solid ${dividerColor}` }}
        >
          {/* A reader who can see private content gets the Board/Public
              switch — the thing they'd reach for here. A public or
              unauthenticated reader has no private view to preview, so the
              district's own mark takes the slot instead rather than sitting
              empty. */}
          {hasVisibilityToggle ? (
            <VisibilityToggle
              publicPreview={publicPreview}
              onChange={onPublicPreviewChange}
              fg={fg}
              trackBg={trackBg}
            />
          ) : (
            (districtName || brandLogo) && (
              <div className="flex items-center gap-2.5" dir="ltr">
                {brandLogo && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={brandLogo}
                    alt=""
                    className="shrink-0 rounded-lg object-contain"
                    style={{ height: 40, width: "auto", maxWidth: 160, background: "rgba(255,255,255,0.08)" }}
                  />
                )}
                {districtName && (
                  <p
                    className="flex-1 min-w-0 text-left leading-snug font-medium"
                    style={{ color: fgActive, fontSize: "15px", overflowWrap: "anywhere" }}
                  >
                    {districtName}
                  </p>
                )}
              </div>
            )
          )}

          {showTranslate && (
            <TranslatePageControl
              className="w-full"
              menuPlacement="up"
              triggerStyle={{
                color: fg,
                ...selectSurface,
                height: 40,
                borderRadius: 10,
                fontSize: "15px",
                fontWeight: 400,
              }}
            />
          )}

          <div data-tour="meeting-text-size" className="flex items-center gap-2.5">
            <div
              className="flex min-w-0 flex-1 items-center rounded-[10px]"
              style={{ background: trackBg, height: 48 }}
            >
              <FontSizeSlider
                scale={fontScale}
                onChange={onFontScaleChange}
                fg={fg}
                track={`color-mix(in srgb, ${fg} 28%, transparent)`}
                // contain: inline-size — a range input's intrinsic width must not
                // size the sidebar; it fills whatever the row has.
                className="flex flex-1 min-w-0 items-center [contain:inline-size]"
              />
            </div>
            <button
              type="button"
              onClick={onToggleCollapse}
              aria-label="Collapse sidebar"
              className={`hidden md:inline-flex shrink-0 items-center justify-center rounded-[10px] ${HOVER_LIFT}`}
              style={{ width: 48, height: 48, color: fg, background: trackBg }}
            >
              <PanelLeftClose className="w-[22px] h-[22px]" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </aside>
    </div>
    </>
  );
}
