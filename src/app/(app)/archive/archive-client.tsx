"use client";

import { useRef, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import dynamic from "next/dynamic";
import { CirclePlay, ExternalLink, LogIn } from "lucide-react";
import { useRole } from "@/lib/role-context";
import { cn } from "@/lib/utils";
import type { ArchiveFilters, ArchiveSearchResult } from "@/lib/db/queries";
import type { PublicVideoLink } from "@/lib/video-link";
import type { TourStep } from "@/components/guided-tour";
import SuccessDialog from "@/components/success-dialog";
import { ContentReveal } from "@/components/content-reveal";
import ArchiveMeetingTile from "./archive-meeting-tile";
import TranslatePageControl from "@/components/translate-page-control";

// Dormant until a "start-tour" event, so it has no business in the chunk that
// paints the page. framer-motion is why it is heavy.
const GuidedTour = dynamic(() => import("@/components/guided-tour"), { ssr: false });

const ARCHIVE_TOUR_STEPS: TourStep[] = [
  {
    target: "_welcome",
    title: "Published Agendas",
    description:
      "Browse every published board meeting agenda here. Use search and filters to jump to a specific meeting or agenda item.",
  },
  {
    target: "archive-search",
    title: "Search & Filters",
    description:
      "Type a keyword or pick dates, then press Search; choosing a school year filters right away. Keyword results list the matching agenda items under each meeting.",
    placement: "bottom",
  },
  {
    target: "archive-meeting-card",
    title: "Meeting Cards",
    description:
      "Each card shows a published meeting's date, title, time, and location. View (and Edit, for superusers) sits beside the date; Print and any Podcast Briefing or Phone Briefing buttons are on the right.",
    placement: "bottom",
  },
  {
    target: "archive-edit-btn",
    title: "Edit",
    description:
      "Opens the agenda editor. This meeting is published, so titles and order are locked unless you unpublish it — you can still add descriptions and attachments.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN"],
  },
  {
    target: "archive-view-btn",
    title: "View",
    description:
      "Opens the agenda viewer. Alongside the public agenda you'll see the board-only material your role allows, marked with a red Board only label.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN", "ADMIN", "BOARD_PRESIDENT", "BOARD_MEMBER"],
  },
  {
    target: "archive-view-btn",
    title: "View",
    description:
      "Opens the published agenda exactly as visitors see it on the public site.",
    placement: "bottom",
    requiresRole: ["STAFF", "READER", "PUBLIC"],
  },
  {
    target: "archive-print-btn",
    title: "Print Agenda",
    description:
      "Download the public agenda as a PDF to print or save. Once minutes are approved, Print opens a menu that includes them too.",
    placement: "bottom",
    requiresRole: ["PUBLIC", "READER"],
  },
  {
    target: "archive-print-menu",
    title: "Print & Downloads",
    description:
      "Open Print to download the Public or Board Agenda, the Public or Board Packet (paid plan — the agenda plus the attachments you pick), the Meeting Summary when shared, and approved minutes once uploaded.",
    placement: "bottom",
    requiresRole: ["SUPERUSER", "PLATFORM_ADMIN", "ADMIN"],
  },
  {
    target: "archive-print-menu",
    title: "Print & Downloads",
    description:
      "Open Print to download the Public or Board Agenda. The Meeting Summary and approved minutes appear here too when they're available.",
    placement: "bottom",
    requiresRole: ["BOARD_PRESIDENT", "BOARD_MEMBER"],
  },
  {
    target: "archive-print-menu",
    title: "Print & Downloads",
    description:
      "Open Print to download the Public Agenda PDF, plus the approved minutes once they're uploaded.",
    placement: "bottom",
    requiresRole: ["STAFF"],
  },
];

interface ArchiveClientProps {
  searchArchive: (filters: ArchiveFilters) => Promise<{
    meetings: ArchiveSearchResult[];
    totalCount: number;
    schoolYears: string[];
  }>;
  initialMeetings: ArchiveSearchResult[];
  initialTotalCount: number;
  initialSchoolYears: string[];
  hiddenFromPublic?: boolean;
  /** The district's Video Recording Link, when set — shown above the search. */
  videoLink?: PublicVideoLink | null;
  /** The caller's number on file, for the Call me dialog; undefined = fetch it. */
  callPhone?: string | null;
  /**
   * The district's archive is in PDF-only mode and the viewer is anonymous:
   * tiles with an agenda PDF download, date filters, and no keyword search
   * (it matches item text) or links into the meeting. The server already cut
   * each result back to its tile; this only shapes the UI around that.
   */
  pdfOnly?: boolean;
  /** FREE: the released meeting, which keeps its full tile in a PDF-only archive. */
  portalMeetingId?: string | null;
}

export default function ArchiveClient({
  initialMeetings,
  initialTotalCount,
  initialSchoolYears,
  hiddenFromPublic,
  searchArchive,
  videoLink,
  callPhone,
  pdfOnly = false,
  portalMeetingId = null,
}: ArchiveClientProps) {
  const { role, isProEnabled, tenantSlug, districtName } = useRole();
  // READER is authenticated but their UI matches the unauthenticated PUBLIC view.
  const isPublicView = role === "PUBLIC" || role === "READER";
  const prefix = tenantSlug ? `/${tenantSlug}` : "";
  const [unpublishedConfirmation, setUnpublishedConfirmation] = useState<{ title: string } | null>(null);
  const [searchInput, setSearchInput] = useState("");
  const [dateFromInput, setDateFromInput] = useState("");
  const [dateToInput, setDateToInput] = useState("");
  // Applied filters
  const [search, setSearch] = useState("");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [selectedYear, setSelectedYear] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const isSearching = !!(search || dateFrom || dateTo || selectedYear);

  const [meetings, setMeetings] = useState(initialMeetings);
  const [, setTotalCount] = useState(initialTotalCount);
  const [schoolYears, setSchoolYears] = useState(initialSchoolYears);
  const [isPending, startTransition] = useTransition();
  const [searchExpanded, setSearchExpanded] = useState(false);

  function doSearch(overrides: {
    search?: string;
    dateFrom?: string;
    dateTo?: string;
    schoolYear?: string;
  } = {}) {
    const filters = {
      search: overrides.search ?? search,
      dateFrom: overrides.dateFrom ?? dateFrom,
      dateTo: overrides.dateTo ?? dateTo,
      schoolYear: overrides.schoolYear ?? selectedYear,
    };
    startTransition(async () => {
      const result = await searchArchive(filters);
      setMeetings(result.meetings);
      setTotalCount(result.totalCount);
      setSchoolYears(result.schoolYears);
    });
  }

  function applySearch() {
    setSearch(searchInput);
    setDateFrom(dateFromInput);
    setDateTo(dateToInput);
    doSearch({
      search: searchInput,
      dateFrom: dateFromInput,
      dateTo: dateToInput,
    });
  }

  function clearSearch() {
    setSearchInput("");
    setDateFromInput("");
    setDateToInput("");
    setSearch("");
    setDateFrom("");
    setDateTo("");
    setSelectedYear("");
    searchRef.current?.focus();
    doSearch({ search: "", dateFrom: "", dateTo: "", schoolYear: "" });
  }

  function handleYearChange(year: string) {
    setSelectedYear(year);
    doSearch({ schoolYear: year });
  }

  if (hiddenFromPublic) {
    return (
      <div className="max-w-5xl mx-auto px-4 md:px-6 py-16 md:py-24 flex flex-col items-center text-center">
        <svg aria-hidden="true" className="w-12 h-12 mb-4" style={{ color: "var(--text-light)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 10.5V6.75a4.5 4.5 0 10-9 0v3.75m-.75 11.25h10.5a2.25 2.25 0 002.25-2.25v-6.75a2.25 2.25 0 00-2.25-2.25H6.75a2.25 2.25 0 00-2.25 2.25v6.75a2.25 2.25 0 002.25 2.25z" />
        </svg>
        <h2 className="font-semibold mb-2" style={{ fontSize: "1.25rem", color: "var(--primary-900)" }}>Board Agendas are Restricted</h2>
        <p className="mb-5" style={{ color: "var(--text-muted)", fontSize: "1rem", maxWidth: 400 }}>
          Access to meeting agendas requires authentication. Please sign in to view published meetings.
        </p>
        <a
          href={`${prefix}/login`}
          className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2.5 font-semibold transition-colors hover:opacity-90"
          style={{ background: "var(--primary-900)", color: "white", fontSize: "0.9375rem" }}
        >
          <LogIn className="size-4" strokeWidth={1.75} />
          Sign In
        </a>
      </div>
    );
  }

  return (
    <ContentReveal className="max-w-5xl mx-auto px-4 md:px-6 py-6 md:py-10">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          {/* Only for a visitor who is not signed in: someone with an account
              already knows whose agendas these are, and the sidebar names them. */}
          {districtName && role === "PUBLIC" && (
            <p
              className="hidden md:block uppercase tracking-widest font-semibold mb-1"
              style={{ color: "var(--text-muted)", fontSize: "0.875rem", letterSpacing: "0.12em" }}
            >
              {districtName}
            </p>
          )}
          <h1
            className="font-semibold tracking-tight heading-accent"
            style={{ fontFamily: "var(--font-display)", fontSize: "clamp(1.75rem, 5vw, 2.25rem)" }}
          >
            Published Agendas
          </h1>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {/* No sidebar for a PUBLIC visitor here (see isPublicArchiveRoute) — this is the only Sign In left on the page. */}
          {role === "PUBLIC" && (
            <a
              href={`${prefix}/login`}
              className="flex h-11 w-40 shrink-0 items-center justify-center gap-2.5 rounded-lg px-3 font-medium transition-colors hover:opacity-90 md:w-44"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem", lineHeight: "1.25rem" }}
            >
              <LogIn className="size-5" strokeWidth={1.75} />
              Sign In
            </a>
          )}
          {videoLink && (
            <a
              href={videoLink.href}
              target="_blank"
              rel="noopener noreferrer"
              title={videoLink.service ? `Meeting videos on ${videoLink.service}` : "Meeting videos online"}
              className="flex h-11 w-40 shrink-0 items-center justify-center gap-2 rounded-lg border px-3 font-medium transition-colors hover:bg-black/5 md:w-44"
              style={{
                color: "var(--text)",
                borderColor: "var(--border-light)",
                background: "var(--card)",
                fontSize: "0.875rem",
                lineHeight: "1.25rem",
              }}
            >
              <CirclePlay className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 truncate">Videos</span>
              <ExternalLink className="size-4 shrink-0 opacity-70" strokeWidth={2} aria-hidden />
              <span className="sr-only">Watch board meetings (opens in a new tab)</span>
            </a>
          )}
          <TranslatePageControl
            className="w-40 shrink-0 md:w-44"
            menuPlacement="down"
            triggerStyle={{
              color: "var(--text)",
              borderColor: "var(--border-light)",
              background: "var(--card)",
              fontSize: "0.875rem",
              fontWeight: 500,
              lineHeight: "1.25rem",
            }}
          />
        </div>
      </div>

      {/* Search and filters. The tour tag sits on this wrapper, not the
          panel inside it: on phones the panel is display:none until its
          accordion opens, and the tour drops steps it cannot draw. */}
      <div
        data-tour="archive-search"
        className="mt-5 mb-8 rounded-xl"
        style={{
          background: "var(--card)",
          border: "1px solid var(--border-light)",
          boxShadow: "0 2px 8px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)",
        }}
      >
        {/* Mobile accordion toggle */}
        <button
          type="button"
          onClick={() => setSearchExpanded(!searchExpanded)}
          className="flex items-center justify-between w-full px-5 py-4 md:hidden"
          style={{ color: "var(--text)", fontSize: "0.9375rem" }}
          aria-expanded={searchExpanded}
          aria-controls="archive-search-panel"
        >
          <span className="flex items-center gap-2.5 font-semibold">
            <svg aria-hidden="true" className="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            Search &amp; Filters
            {isSearching && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-full font-semibold" style={{ background: "var(--primary-100)", color: "var(--primary-700)", fontSize: "0.75rem" }}>
                Active
              </span>
            )}
          </span>
          <svg
            aria-hidden="true"
            className="w-4 h-4 shrink-0 transition-transform"
            style={{ transform: searchExpanded ? "rotate(180deg)" : "rotate(0deg)", color: "var(--text-muted)" }}
            fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        <div id="archive-search-panel" className={`px-5 pb-5 pt-5 md:pt-5 ${searchExpanded ? "block" : "hidden"} md:block`}>
          {/* Search — full width. Not offered in PDF-only mode: it matches
              agenda item text, which only the Public Portal shows. */}
          <div className={cn("relative mb-4", pdfOnly && "hidden")}>
            <svg
              aria-hidden="true"
              className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 pointer-events-none"
              style={{ color: "var(--text-light)" }}
              fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <label htmlFor="archive-search-input" className="sr-only">Search published agendas</label>
            <input
              ref={searchRef}
              id="archive-search-input"
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") applySearch(); }}
              placeholder="Search meetings, items, descriptions..."
              title="Search published agendas"
              className="w-full rounded-lg pl-10 pr-8 transition-colors"
              style={{ fontSize: "1rem", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--text)", height: "44px" }}
            />
            {searchInput && (
              <button
                type="button"
                onClick={clearSearch}
                aria-label="Clear search"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-full p-0.5 transition-colors hover:opacity-70"
                style={{ color: "var(--text-light)" }}
              >
                <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            )}
          </div>

          {/* From / To / Year — all in one row */}
          <div className={`grid gap-3 mb-4 ${schoolYears.length > 0 ? "grid-cols-3" : "grid-cols-2"}`}>
            <div>
              <label htmlFor="archive-date-from" className="block font-medium mb-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>From</label>
              <input
                id="archive-date-from"
                type="date"
                value={dateFromInput}
                onChange={(e) => setDateFromInput(e.target.value)}
                title="Filter meetings from date"
                className="w-full rounded-lg px-3 transition-colors"
                style={{ fontSize: "1rem", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--text)", height: "44px", WebkitAppearance: "none", appearance: "none" }}
              />
            </div>
            <div>
              <label htmlFor="archive-date-to" className="block font-medium mb-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>To</label>
              <input
                id="archive-date-to"
                type="date"
                value={dateToInput}
                onChange={(e) => setDateToInput(e.target.value)}
                title="Filter meetings to date"
                className="w-full rounded-lg px-3 transition-colors"
                style={{ fontSize: "1rem", border: "1px solid var(--border-strong)", background: "var(--surface)", color: "var(--text)", height: "44px", WebkitAppearance: "none", appearance: "none" }}
              />
            </div>
            {schoolYears.length > 0 && (
              <div>
                <label htmlFor="archive-year" className="block font-medium mb-1.5" style={{ fontSize: "0.8125rem", color: "var(--text-muted)" }}>Year</label>
                <select
                  id="archive-year"
                  value={selectedYear}
                  onChange={(e) => handleYearChange(e.target.value)}
                  title="Filter by school year"
                  className="appearance-none w-full px-3 rounded-lg font-medium transition-all duration-200"
                  style={{
                    height: "44px",
                    backgroundColor: selectedYear ? "var(--primary-100)" : "var(--surface)",
                    color: selectedYear ? "var(--primary-700)" : "var(--text-muted)",
                    border: selectedYear ? "1px solid var(--primary-300)" : "1px solid var(--border-strong)",
                    fontSize: "0.9375rem",
                    paddingRight: "2rem",
                    backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' fill='none' stroke='%236b7280' viewBox='0 0 24 24' stroke-width='2'%3E%3Cpath stroke-linecap='round' stroke-linejoin='round' d='M19 9l-7 7-7-7'/%3E%3C/svg%3E")`,
                    backgroundRepeat: "no-repeat",
                    backgroundPosition: "right 0.5rem center",
                  }}
                >
                  <option value="">All Years</option>
                  {schoolYears.map((yr) => (
                    <option key={yr} value={yr}>{yr}</option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Actions row */}
          <div className="flex flex-wrap gap-2.5 items-center">
            <button
              type="button"
              onClick={applySearch}
              disabled={isPending}
              aria-busy={isPending || undefined}
              className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg font-medium transition-all duration-200 hover:opacity-90 disabled:opacity-80"
              style={{ background: "var(--primary-900)", color: "white", fontSize: "0.875rem" }}
            >
              {isPending ? (
                <Loader2 aria-hidden="true" className="w-4 h-4 animate-spin" />
              ) : (
                <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              )}
              {isPending ? "Searching…" : "Search"}
            </button>
            {isSearching && (
              <button
                type="button"
                onClick={clearSearch}
                className="flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg font-medium transition-all duration-200 hover:opacity-80"
                style={{ background: "var(--surface)", color: "var(--text-muted)", border: "1px solid var(--border)", fontSize: "0.875rem" }}
              >
                <svg aria-hidden="true" className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
                Clear
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Announced for screen readers; sighted users get the Search button's
          spinner and the dimmed results below. */}
      <span className="sr-only" role="status">{isPending ? "Searching…" : ""}</span>

      {/* Results. While a search runs the previous results stay in place,
          dimmed and inert, instead of being swapped for a placeholder: the page
          does not jump, and a stale tile cannot be opened mid-search. */}
      {(meetings.length > 0 || isPending) && (
        <div
          className={`space-y-3 transition-opacity duration-150 ${isPending ? "opacity-50 pointer-events-none" : ""}`}
          aria-busy={isPending || undefined}
        >
          {meetings.map((meeting, idx) => (
            <ArchiveMeetingTile
              key={meeting.id}
              meeting={meeting}
              role={role}
              prefix={prefix}
              isProEnabled={isProEnabled}
              isPublicView={isPublicView}
              index={idx}
              showMatchingItems={!!search && !pdfOnly}
              callPhone={callPhone}
              pdfOnly={pdfOnly && meeting.id !== portalMeetingId}
            />
          ))}
        </div>
      )}

      {!isPending && meetings.length === 0 && (
        <div className="text-center py-16" style={{ color: "var(--text-light)" }}>
          <svg aria-hidden="true" className="w-12 h-12 mx-auto mb-3" style={{ color: "var(--border)" }} fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="1">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
          <p style={{ fontSize: "1rem" }}>No meetings match. Try a different keyword, or clear the search to see every published meeting.</p>
        </div>
      )}

      <GuidedTour tourId="archive" steps={ARCHIVE_TOUR_STEPS} eventName="start-tour" />

      <SuccessDialog
        open={!!unpublishedConfirmation}
        onClose={() => setUnpublishedConfirmation(null)}
        ariaId="unpublish-confirm-archive"
        title="Meeting unpublished"
        body={
          <><strong style={{ color: "var(--text)" }}>{unpublishedConfirmation?.title}</strong> is no longer publicly accessible.</>
        }
      />
    </ContentReveal>
  );
}
